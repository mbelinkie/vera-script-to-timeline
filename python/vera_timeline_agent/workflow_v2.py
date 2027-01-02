"""Verified v2 package delivery through the injected Resolve scripting API.

This module deliberately uses only the standard library plus the already accepted
v1 Studio adapter.  The immutable native OTIO is independently attested and
structurally checked before its separate, one-use Resolve import route.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import platform
import re
import stat
import wave
from collections.abc import Callable, Mapping, Sequence
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from fractions import Fraction
from itertools import pairwise
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from time import perf_counter
from typing import Any, TypedDict, TypeGuard, cast

from . import (
    graphic_background_native,
    lower_third_native,
    native_image_motion,
    quote_box_native,
    table_native,
)
from .build_problems import BuildProblemCode
from .intro_bubble_native import (
    BubbleShot,
    IntroBubbleError,
    bubble_problem,
    create_bubble_timeline,
    require_fonts,
    require_installed_title,
)
from .music_input import SOUND_LANES, highest_sound_lane
from .ordinary_pdf_package import (
    NATIVE_REFUSAL,
    PICTURES_KIND,
    PdfPackageError,
    check_pdf_events,
    fill_paths,
    is_pdf_event,
    pdf_files,
    pictures_bytes,
    pictures_path,
    shows_pdf_pictures,
)
from .presenter_still_crop import crop_transform, valid_crop
from .production_notes import STAMP_KEY, is_note_event
from .quote_template_registry import (
    QuoteRegistryError,
    QuoteTemplateRegistry,
    ev24_profile,
    local_quote_template_registry,
)
from .resolve_studio_versions import (
    BAR_REMOVAL_IDENTITIES,
    BUILD_IDENTITIES,
    CROSS_DISSOLVE_IDENTITIES,
    EDGE_WIPE_IDENTITIES,
    EXPANDED_STILL_OTIO_IDENTITIES,
    IMAGE_MOTION_IDENTITIES,
    INTRO_OUTRO_IDENTITIES,
    OPENING_FADE_IDENTITIES,
    RESTRICTED_TRANSITION_IDENTITIES,
    ROW_AUDIO_IDENTITIES,
    SOURCE_AUDIO_24FPS_PROFILES,
    SOURCE_AUDIO_IDENTITIES,
    STILL_WITH_MUSIC_IDENTITIES,
    STUDIO_21_2_1,
    SWISH_IDENTITIES,
    unsupported_resolve_message,
)
from .row_timeline_map import make_row_timeline_map, observe_item_details
from .studio_graphics_runtime import BadgeBuildCopy
from .studio_spike import (
    StudioSpikeError,
    _project_settings,
    _still_source_frame_duration,
)
from .transition_delivery_v2 import (
    MISSING_TRANSITION_CODE,
    SwishRefusal,
    TransitionRefusal,
    add_edge_wipes_to_otio,
    apply_guarded_transition,
    is_edge_wipe,
    is_swish,
    observe_native_transition,
    swish_blur_matches,
    validate_signed_transitions,
    verify_edge_wipe_otio,
)
from .workflow_delivery import (
    PublicResolveAdapter as AcceptedDeliveryAdapter,
)
from .workflow_package import SOURCE_PINS

ATTESTATION_SCHEMA_V2 = "vera-injected-delivery-attestation/v2"
VIEW_SCHEMA_V2 = "resolve-native-view/v2"
RECEIPT_SCHEMA_V2 = "v2-package-verification/v1"
DELIVERY_VERSION = "2"
BUILD_FILE_NAMES = (
    "timeline-manifest.json",
    "build-report.json",
    "script-document.json",
    "compiler-dependencies.json",
    "delivery-view.json",
    "timeline.otio",
    "package-verification.json",
)
OPTIONAL_BUILD_FILE_NAMES = ("encoded-bars.json",)
ATTESTATION_KEYS = {
    "schemaVersion",
    "status",
    "sourcePins",
    "packageDir",
    "buildId",
    "projectName",
    "timelineName",
    "verifiedAt",
    "verifier",
    "verification",
    "packageFiles",
    "files",
}
RECEIPT_KEYS = {
    "schemaVersion",
    "status",
    "buildId",
    "manifestId",
    "reportId",
    "documentId",
    "eventCount",
    "manifestEventCount",
    "markerCount",
    "mediaCount",
    "fileHashes",
    "sourceHashes",
    "preparations",
}
PREPARATION_RECEIPT_KEYS = {
    "path",
    "receiptHash",
    "bindingHash",
    "mappingHash",
    "profileHash",
    "toolHash",
    "originalHash",
    "deliveredHash",
    "originalProbeHash",
    "deliveredProbeHash",
}
_RAW_HASH = re.compile(r"[0-9a-f]{64}\Z")
_CONTENT_HASH = re.compile(r"sha256:[0-9a-f]{64}\Z")
_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\Z")
_TARGET_SUFFIX = re.compile(r"[0-9a-f]{12}\Z")
_SUPPORTED_INTEGER_RATES = {(24, 1), (25, 1), (30, 1)}
_QUALIFIED_FRACTIONAL_RATE = (24000, 1001)
_UNVERIFIED_2997_RATE = (30000, 1001)
_SUPPORTED_PACKAGE_RATES = {
    *_SUPPORTED_INTEGER_RATES,
    _QUALIFIED_FRACTIONAL_RATE,
    _UNVERIFIED_2997_RATE,
}
_UNVERIFIED_2997_REFUSAL = (
    "Native 29.97 fps builds have not been checked in Resolve. "
    "Use --allow-unverified-2997 with --existing-project only for the Resolve check."
)
# #574/#576 measured 24 fps A5 music (with moving picture). #658 measured A5
# music beside a matched, prepared still at the other rates on Studio 21.2.0
# build 6; other music/picture combinations at those rates stay refused.
_NATIVE_STILL_MUSIC_RATES = frozenset({(24000, 1001), (25, 1), (30, 1)})
_NATIVE_MUSIC_RATES = frozenset({(24, 1), *_NATIVE_STILL_MUSIC_RATES})
# A sound plays on its role's lane, or on another free one when it overlaps (#1194).
# #646 and #2334 admit the measured A6-A8 routes only at exact 24 fps, in a
# new project. Music on A5 keeps its own profiles.
_SOUND_KINDS = frozenset({"music", "row_audio"})
_ROW_AUDIO_RATE_REFUSAL = (
    "sounds that need audio tracks A6 to A8 can be built only at 24 fps"
)
_ROW_AUDIO_PROJECT_REFUSAL = (
    "sounds that need audio tracks A6 to A8 can be built only into a new project"
)
_ROW_AUDIO_BUILD_REFUSAL = (
    "sounds that need audio tracks A6 to A8 need Resolve Studio "
    "21.2.0 build 6 or a qualified Studio 21.2.1 build 7 Build"
)
# Read the reopened timeline's rate for these routes as well as the project's.
_REOPENED_RATE_CHECKED = frozenset({"23.976", "25", "29.97", "30", "25.000", "30.000"})
_MARKER_COLORS = {
    "BLUE": "Blue",
    "CYAN": "Cyan",
    "GREEN": "Green",
    "ORANGE": "Orange",
    "PINK": "Pink",
    "PURPLE": "Purple",
    "RED": "Red",
    "YELLOW": "Yellow",
}


class WorkflowV2Error(ValueError):
    """The pinned v2 handoff is invalid or cannot be delivered safely."""


class PackageChangedError(WorkflowV2Error):
    """An attested inventory or file no longer matches its check."""


@dataclass(frozen=True)
class VerifiedPackageV2:
    root: Path
    manifest: dict[str, Any]
    view: dict[str, Any]
    attestation: dict[str, Any]
    prepared_motion_sources: frozenset[str] = frozenset()
    quote_project_id: str = ""
    quote_bindings: list[dict[str, Any]] = field(default_factory=list)
    lower_third_badge_hashes: dict[str, str] = field(default_factory=dict)
    lower_third_badges: dict[str, BadgeBuildCopy] = field(default_factory=dict)
    # The script asked for a Swish that was built as a named Cut, so no plan names it.
    swish_cut: bool = False
    # What Prep Media froze for the Intro and Outro, or empty (#2559).
    intro_outro: dict[str, Any] = field(default_factory=dict)


def _digest(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def _strict_object(payload: bytes, label: str) -> dict[str, Any]:
    def pairs(values: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in values:
            if key in result:
                raise WorkflowV2Error(f"{label} contains duplicate JSON keys")
            result[key] = value
        return result

    def invalid_constant(_value: str) -> None:
        raise WorkflowV2Error(f"{label} contains a non-finite JSON number")

    def finite_float(value: str) -> float:
        parsed = float(value)
        if not math.isfinite(parsed):
            raise WorkflowV2Error(f"{label} contains a non-finite JSON number")
        return parsed

    try:
        value = json.loads(
            payload.decode("utf-8"),
            object_pairs_hook=pairs,
            parse_constant=invalid_constant,
            parse_float=finite_float,
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise WorkflowV2Error(f"{label} is not valid UTF-8 JSON") from error
    if not isinstance(value, dict):
        raise WorkflowV2Error(f"{label} must be one JSON object")
    return cast(dict[str, Any], value)


def _regular_absolute(path: Path, label: str, *, directory: bool) -> Path:
    absolute = Path(os.path.abspath(os.fspath(path)))
    for candidate in (absolute, *absolute.parents):
        try:
            info = candidate.lstat()
        except OSError as error:
            raise WorkflowV2Error(f"{label} path is unavailable") from error
        if stat.S_ISLNK(info.st_mode):
            raise WorkflowV2Error(f"{label} path contains a symbolic link")
    try:
        info = absolute.lstat()
    except OSError as error:
        raise WorkflowV2Error(f"{label} path is unavailable") from error
    wanted = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    if not wanted:
        raise WorkflowV2Error(
            f"{label} must be a regular {'directory' if directory else 'file'}"
        )
    return absolute


def _read_regular(path: Path, label: str, *, max_bytes: int | None = None) -> bytes:
    _regular_absolute(path, label, directory=False)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(path, flags)
    except OSError as error:
        raise WorkflowV2Error(f"{label} could not be opened safely") from error
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode):
            raise WorkflowV2Error(f"{label} is not a regular file")
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = os.read(descriptor, 1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if max_bytes is not None and total > max_bytes:
                raise WorkflowV2Error(f"{label} exceeds the supported size")
            chunks.append(chunk)
        after = os.fstat(descriptor)
        if (before.st_dev, before.st_ino, before.st_size) != (
            after.st_dev,
            after.st_ino,
            after.st_size,
        ) or total != before.st_size:
            raise WorkflowV2Error(f"{label} changed while it was read")
        return b"".join(chunks)
    finally:
        os.close(descriptor)


def _hash_regular(path: Path, label: str) -> tuple[str, int]:
    _regular_absolute(path, label, directory=False)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(path, flags)
    except OSError as error:
        raise WorkflowV2Error(f"{label} could not be opened safely") from error
    digest = hashlib.sha256()
    total = 0
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode):
            raise WorkflowV2Error(f"{label} is not a regular file")
        while True:
            chunk = os.read(descriptor, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
            total += len(chunk)
        after = os.fstat(descriptor)
        if (
            before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
            or before.st_ctime_ns != after.st_ctime_ns
            or total != before.st_size
        ):
            raise PackageChangedError(f"{label} changed while it was hashed")
        return digest.hexdigest(), total
    finally:
        os.close(descriptor)


def _inventory(root: Path) -> list[dict[str, Any]]:
    _regular_absolute(root, "package", directory=True)
    entries: list[dict[str, Any]] = []
    try:
        paths = sorted(
            root.rglob("*"), key=lambda item: item.relative_to(root).as_posix()
        )
    except OSError as error:
        raise WorkflowV2Error("package inventory could not be read") from error
    for path in paths:
        try:
            info = path.lstat()
        except FileNotFoundError as error:
            raise PackageChangedError("package changed during inventory") from error
        if stat.S_ISLNK(info.st_mode):
            raise WorkflowV2Error("package contains a symbolic link")
        if stat.S_ISDIR(info.st_mode):
            continue
        if not stat.S_ISREG(info.st_mode):
            raise WorkflowV2Error("package contains a non-regular entry")
        digest, size = _hash_regular(path, "package entry")
        entries.append(
            {
                "path": path.relative_to(root).as_posix(),
                "sha256": digest,
                "sizeBytes": size,
            }
        )
    if not entries:
        raise PackageChangedError("attested package is now empty")
    return entries


def _safe_relative(value: object, label: str) -> str:
    if not isinstance(value, str) or not value or "\\" in value:
        raise WorkflowV2Error(f"{label} must be a package-relative POSIX path")
    path = PurePosixPath(value)
    if (
        path.is_absolute()
        or value != path.as_posix()
        or any(part in {"", ".", ".."} for part in path.parts)
    ):
        raise WorkflowV2Error(f"{label} must stay inside the package")
    return path.as_posix()


def _package_path(root: Path, relative: object, label: str) -> Path:
    safe = _safe_relative(relative, label)
    path = root.joinpath(*PurePosixPath(safe).parts)
    _regular_absolute(path, label, directory=False)
    return path


def _read_package_json(root: Path, relative: str) -> dict[str, Any]:
    return _strict_object(
        _read_regular(
            _package_path(root, relative, "package file"),
            "package JSON",
            max_bytes=128 * 1024 * 1024,
        ),
        "package JSON",
    )


def _closed(value: object, keys: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != keys:
        raise WorkflowV2Error(f"{label} has unsupported fields")
    return cast(dict[str, Any], value)


def _raw_hash(value: object, label: str) -> str:
    if not isinstance(value, str) or _RAW_HASH.fullmatch(value) is None:
        raise WorkflowV2Error(f"{label} is not a raw SHA-256 digest")
    return value


def _content_hash(value: object, label: str) -> str:
    if not isinstance(value, str) or _CONTENT_HASH.fullmatch(value) is None:
        raise WorkflowV2Error(f"{label} is not a sha256 content hash")
    return value


def _positive_int(value: object) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _nonnegative_int(value: object) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _frame_range(value: object, label: str) -> tuple[int, int]:
    if not isinstance(value, Mapping):
        raise WorkflowV2Error(f"{label} is missing")
    start = value.get("startFrame")
    duration = value.get("durationFrames")
    if not _nonnegative_int(start) or not _positive_int(duration):
        raise WorkflowV2Error(f"{label} is not a positive frame range")
    return start, duration


def _manifest_range(value: object, label: str) -> tuple[int, int]:
    if value is None:
        raise WorkflowV2Error(f"{label} is absent")
    if not isinstance(value, Mapping):
        raise WorkflowV2Error(f"{label} is malformed")
    start = value.get("startFrame")
    end = value.get("endFrame")
    if not _nonnegative_int(start) or not _positive_int(end):
        raise WorkflowV2Error(f"{label} is malformed")
    if end <= start:
        raise WorkflowV2Error(f"{label} is malformed")
    return start, end - start


def _frame_rate(timeline: Mapping[str, Any]) -> tuple[int, int]:
    value = timeline.get("frameRate")
    if not isinstance(value, Mapping):
        raise WorkflowV2Error("timeline frame rate is missing")
    numerator, denominator = value.get("numerator"), value.get("denominator")
    if not _positive_int(numerator) or not _positive_int(denominator):
        raise WorkflowV2Error("timeline frame rate is malformed")
    return numerator, denominator


def _parse_timestamp(value: object) -> None:
    from datetime import datetime

    if not isinstance(value, str):
        raise WorkflowV2Error("attestation timestamp is missing")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as error:
        raise WorkflowV2Error("attestation timestamp is invalid") from error
    if parsed.utcoffset() is None:
        raise WorkflowV2Error("attestation timestamp must include a timezone")


def _load_attestation(path: Path, expected_sha256: str) -> tuple[dict[str, Any], Path]:
    if (
        not isinstance(expected_sha256, str)
        or _RAW_HASH.fullmatch(expected_sha256) is None
    ):
        raise WorkflowV2Error("expected attestation digest is malformed")
    absolute = _regular_absolute(path, "attestation", directory=False)
    payload = _read_regular(absolute, "attestation", max_bytes=16 * 1024 * 1024)
    if _digest(payload) != expected_sha256:
        raise PackageChangedError("attestation digest mismatch")
    value = _strict_object(payload, "attestation")
    _closed(value, ATTESTATION_KEYS, "attestation")
    if (
        value["schemaVersion"] != ATTESTATION_SCHEMA_V2
        or value["status"] != "ready_to_import"
        or value["sourcePins"] != SOURCE_PINS
    ):
        raise WorkflowV2Error("attestation is not an accepted v2 handoff")
    root_value = value["packageDir"]
    if not isinstance(root_value, str) or not os.path.isabs(root_value):
        raise WorkflowV2Error("attestation packageDir must be absolute")
    try:
        root = _regular_absolute(Path(root_value), "package", directory=True)
    except WorkflowV2Error as error:
        if isinstance(error.__cause__, FileNotFoundError):
            raise PackageChangedError("attested package is missing") from error
        raise
    if str(root) != root_value or root == Path(root.anchor):
        raise WorkflowV2Error("attestation packageDir must be canonical and non-root")
    if absolute.is_relative_to(root):
        raise WorkflowV2Error("attestation must be outside the package")
    _parse_timestamp(value["verifiedAt"])
    verifier = _closed(
        value["verifier"],
        {"implementation", "pythonVersion", "sourceHashes"},
        "verifier",
    )
    if (
        verifier["implementation"] != "CPython"
        or verifier["pythonVersion"] != "3.12.14"
    ):
        raise WorkflowV2Error("attestation verifier is not the pinned runtime")
    source_hashes = verifier["sourceHashes"]
    if not isinstance(source_hashes, dict) or not source_hashes:
        raise WorkflowV2Error("attestation source hashes are missing")
    for source_path, digest in source_hashes.items():
        _safe_relative(source_path, "verifier source path")
        _raw_hash(digest, "verifier source hash")
    build_id = value["buildId"]
    if not isinstance(build_id, str) or _UUID.fullmatch(build_id) is None:
        raise WorkflowV2Error("attestation build identity is invalid")
    name = value["projectName"]
    if not isinstance(name, str) or not name.startswith(f"VERA Delivery {build_id} "):
        raise WorkflowV2Error("attestation target name is invalid")
    suffix = name.removeprefix(f"VERA Delivery {build_id} ")
    if _TARGET_SUFFIX.fullmatch(suffix) is None or value["timelineName"] != name:
        raise WorkflowV2Error("attestation target names do not match")
    return value, root


SPOTLIGHT_REFUSAL = "a page's timed highlights await the #169 check in Resolve"
PAGE_REFUSAL = "a clip inside its YouTube page awaits the #165 check in Resolve"


def load_verified_package_v2(
    path: Path, expected_sha256: str, *, allow_missing_media: bool = False
) -> VerifiedPackageV2:
    """Load a closed v2 handoff after independently rehashing all package bytes.

    Reporting an edit never reads media bytes, so it may pass
    ``allow_missing_media`` to tolerate attested files absent from ``Media/``.
    Changed, extra or other missing files are always refused.
    """
    attestation_path = Path(path)
    attestation, root = _load_attestation(attestation_path, expected_sha256)
    build_id = cast(str, attestation["buildId"])
    build_relative = f"Builds/{build_id}"
    expected_file_map = attestation["files"]
    expected_file_names = (
        frozenset(expected_file_map) if isinstance(expected_file_map, dict) else None
    )
    if expected_file_names not in {
        frozenset(BUILD_FILE_NAMES),
        frozenset((*BUILD_FILE_NAMES, *OPTIONAL_BUILD_FILE_NAMES)),
    }:
        raise WorkflowV2Error("attestation file digest map is incomplete")
    for digest in expected_file_map.values():
        _raw_hash(digest, "attested package file hash")

    inventory = _inventory(root)
    attested = attestation["packageFiles"]
    expected_inventory = attested
    if allow_missing_media and isinstance(attested, list):
        present = {entry["path"] for entry in inventory}
        expected_inventory = [
            entry
            for entry in attested
            if entry["path"] in present or not entry["path"].startswith("Media/")
        ]
    if expected_inventory != inventory:
        raise PackageChangedError("package inventory changed after verification")
    # A missing file keeps its attested hash, which the receipt must also match.
    inventory_by_path = {entry["path"]: entry for entry in attested}
    receipt_rel = f"{build_relative}/package-verification.json"
    for filename in expected_file_map:
        relative = f"{build_relative}/{filename}"
        entry = inventory_by_path.get(relative)
        if entry is None or entry["sha256"] != expected_file_map[filename]:
            raise WorkflowV2Error("attested package file bytes do not match")

    manifest = _read_package_json(root, f"{build_relative}/timeline-manifest.json")
    report = _read_package_json(root, f"{build_relative}/build-report.json")
    document = _read_package_json(root, f"{build_relative}/script-document.json")
    dependencies = _read_package_json(
        root, f"{build_relative}/compiler-dependencies.json"
    )
    view = _read_package_json(root, f"{build_relative}/delivery-view.json")
    receipt = _read_package_json(root, receipt_rel)
    # Every reader comes through here, and each would show the clip without its page.
    if any("youtubePageComposite" in event for event in manifest["events"]):
        raise WorkflowV2Error(PAGE_REFUSAL)
    if any("pageSpotlight" in event for event in manifest["events"]):
        raise WorkflowV2Error(SPOTLIGHT_REFUSAL)
    if any("articleFrameComposite" in event for event in manifest["events"]):
        raise WorkflowV2Error(
            "Article frame sequences await exact-clock native qualification"
        )
    if any(
        isinstance(event.get("music"), Mapping) and "levelPoints" in event["music"]
        for event in manifest["events"]
    ):
        raise WorkflowV2Error("Resolve delivery does not yet support audio ducking.")
    bars_enabled = (
        isinstance(dependencies.get("authoringDefaults"), Mapping)
        and dependencies["authoringDefaults"].get("hideEncodedBars") is True
    )
    if bars_enabled != ("encoded-bars.json" in expected_file_map):
        raise WorkflowV2Error(
            "attestation bar-removal evidence differs from the frozen setting"
        )
    bar_evidence = (
        _read_package_json(root, f"{build_relative}/encoded-bars.json")
        if bars_enabled
        else None
    )
    _closed(
        receipt,
        RECEIPT_KEYS | (receipt.keys() & {"lowerThirdBadgeHashes"}),
        "package receipt",
    )
    if (
        manifest.get("schemaVersion") != "timeline-manifest/v2"
        or report.get("schemaVersion") != "build-report/v2"
        or report.get("status") != "ready"
        or manifest.get("buildId") != build_id
        or receipt.get("schemaVersion") != RECEIPT_SCHEMA_V2
        or receipt.get("status") != "ready_to_import"
        or receipt.get("buildId") != build_id
        or receipt.get("manifestId") != manifest.get("id")
        or receipt.get("reportId") != report.get("id")
        or receipt.get("documentId") != manifest.get("document", {}).get("documentId")
        or report.get("buildId") != build_id
        or report.get("document", {}).get("documentId") != receipt.get("documentId")
        or document.get("schemaVersion") != "script-document/v2"
        or document.get("id") != receipt.get("documentId")
        or dependencies.get("schemaVersion") != "compiler-dependencies/v2"
        or not isinstance(dependencies.get("build"), Mapping)
        or dependencies.get("build", {}).get("buildId") != build_id
        or dependencies.get("build", {}).get("manifestId") != manifest.get("id")
        or dependencies.get("build", {}).get("reportId") != report.get("id")
    ):
        raise WorkflowV2Error(
            "manifest, report, document and receipt identities differ"
        )

    if (
        view.get("schemaVersion") != VIEW_SCHEMA_V2
        or set(view)
        != {
            "schemaVersion",
            "timeline",
            "tracks",
            "sources",
            "events",
            "markers",
            "composition",
        }
        or view.get("timeline") != manifest.get("timeline")
        or view.get("tracks") != manifest.get("tracks")
        or view.get("composition") != manifest.get("composition")
    ):
        raise WorkflowV2Error(
            "delivery view does not preserve manifest settings and topology"
        )
    try:
        check_pdf_events(manifest, dependencies)
    except (PdfPackageError, KeyError, TypeError) as error:
        raise WorkflowV2Error(f"ordinary PDF pictures refused: {error}") from error
    if (
        any(event.get("kind") == "table" for event in manifest["events"])
        and dependencies.get("tableTemplateRevision")
        != table_native.TABLE_TEMPLATE_REVISION
    ):
        raise WorkflowV2Error("Table has no exact frozen EV24 revision")
    _validate_view(view, manifest, root, inventory_by_path, bar_evidence)
    _validate_receipt(receipt, manifest, view, inventory_by_path, receipt_rel)
    badge_hashes = receipt.get("lowerThirdBadgeHashes", {})
    try:
        badges = lower_third_native.verify_packaged_badges(
            root / build_relative, manifest["events"], badge_hashes
        )
    except lower_third_native.StudioGraphicError as error:
        raise WorkflowV2Error(str(error)) from error

    outer_counts = attestation["verification"]
    expected_outer = {
        "eventCount": len(view["events"]),
        "markerCount": len(view["markers"]),
        "mediaCount": len(view["sources"]),
    }
    if outer_counts != expected_outer:
        raise WorkflowV2Error("attestation counts do not match the native view")
    _validate_semantics(manifest, view)

    # Hash closure alone is insufficient: compare the signed native plan to
    # independently loaded *authored* row pairs and preparation evidence.
    try:
        validate_signed_transitions(document, dependencies, manifest, report)
    except TransitionRefusal as error:
        raise WorkflowV2Error(f"signed picture transition refused: {error}") from error

    motion_sources = {
        event["sourceId"]
        for event in view["events"]
        if "imageMotion" in (event.get("pictureTreatment") or {})
    }
    preparations = receipt["preparations"]
    prepared_motion_sources = frozenset(
        source["id"]
        for source in manifest["sources"]
        if source["id"] in motion_sources
        and (key := source.get("preparationRequirementKey")) in preparations
        and _read_package_json(root, preparations[key]["path"])["deliveredProbe"].get(
            "kind"
        )
        == "image"
    )
    if _inventory(root) != inventory:
        raise PackageChangedError("package changed while it was being loaded")
    return VerifiedPackageV2(
        root,
        manifest,
        view,
        attestation,
        prepared_motion_sources,
        document.get("projectId", ""),
        dependencies.get("quoteBoxTemplateBindings", []),
        badge_hashes,
        badges,
        # The warnings were checked against the script just above.
        swish_cut=any(
            diagnostic.get("code") == MISSING_TRANSITION_CODE
            and diagnostic["message"].startswith("Swish ")
            for diagnostic in report.get("diagnostics", [])
        ),
        intro_outro=dependencies.get("introOutro") or {},
    )


def _admit_quote_templates(
    package: VerifiedPackageV2, registry: QuoteTemplateRegistry | None
) -> dict[tuple[str | None, str], quote_box_native.InstalledQuoteTemplate]:
    """Resolve every used pin against the live private registry before mutation."""
    admitted: dict[tuple[str | None, str], quote_box_native.InstalledQuoteTemplate] = {}
    for event in package.view["events"]:
        if event.get("kind") != "quote_box":
            continue
        quote = event["v2Event"]["quoteBox"]
        project_revision = quote.get("templateProjectRevisionId")
        revision = quote["templateRevision"]
        key = (project_revision, revision)
        if key in admitted:
            continue
        try:
            if project_revision is None:
                if revision not in {
                    quote_box_native.QUOTE_BOX_TEMPLATE_REVISION,
                    quote_box_native.QUOTE_BOX_SETTING_SHA256,
                }:
                    raise WorkflowV2Error(
                        "quote box legacy template revision is not the installed pin"
                    )
                template = quote_box_native.InstalledQuoteTemplate(
                    quote_box_native.verify_installed_quote_box_setting(),
                    ev24_profile(),
                )
            else:
                registry = registry or local_quote_template_registry()
                record = registry.resolve_pin(
                    package.quote_project_id, project_revision, revision
                )
                matches = [
                    binding
                    for binding in package.quote_bindings
                    if binding.get("projectRevisionId") == project_revision
                ]
                if matches != [record.frozen_binding()]:
                    raise WorkflowV2Error(
                        "native quote receipt differs from frozen template binding"
                    )
                template = registry.installed_template(record)
            template.verify()
        except (QuoteRegistryError, quote_box_native.QuoteBoxNativeError) as error:
            raise WorkflowV2Error(str(error)) from error
        admitted[key] = template
    return admitted


def _validate_receipt(
    receipt: Mapping[str, Any],
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    inventory_by_path: Mapping[str, Mapping[str, Any]],
    receipt_path: str,
) -> None:
    file_hashes = receipt.get("fileHashes")
    expected_file_hashes = {
        path: "sha256:" + cast(str, entry["sha256"])
        for path, entry in inventory_by_path.items()
        if path != receipt_path
    }
    if file_hashes != expected_file_hashes:
        raise WorkflowV2Error("package receipt file hashes do not match the inventory")
    source_hashes = receipt.get("sourceHashes")
    sources = cast(list[Mapping[str, Any]], view["sources"])
    expected_source_hashes = {
        cast(str, source["id"]): cast(str, source["contentHash"]) for source in sources
    }
    if source_hashes != expected_source_hashes:
        raise WorkflowV2Error("package receipt source hashes do not match the view")
    preparations = receipt.get("preparations")
    if not isinstance(preparations, dict):
        raise WorkflowV2Error("package receipt preparation map is malformed")
    for requirement_key, preparation in preparations.items():
        if not isinstance(requirement_key, str) or not requirement_key:
            raise WorkflowV2Error("package receipt preparation key is malformed")
        record = _closed(preparation, PREPARATION_RECEIPT_KEYS, "preparation receipt")
        path = _safe_relative(record["path"], "preparation receipt path")
        if path not in inventory_by_path:
            raise WorkflowV2Error("preparation receipt file is absent from the package")
        for key in PREPARATION_RECEIPT_KEYS - {"path"}:
            _content_hash(record[key], "preparation receipt digest")
    manifest_bindings = manifest.get("preparationBindings")
    if not isinstance(manifest_bindings, list):
        raise WorkflowV2Error("manifest preparation bindings are malformed")
    manifest_keys = {
        binding.get("requirementKey")
        for binding in manifest_bindings
        if isinstance(binding, Mapping)
    }
    if manifest_keys != set(preparations):
        raise WorkflowV2Error("preparation receipts do not match manifest bindings")
    script_events = cast(list[Mapping[str, Any]], manifest["events"])
    counts = {
        "eventCount": len(view["events"]),
        "manifestEventCount": len(script_events),
        "markerCount": len(view["markers"]),
        "mediaCount": len(sources),
    }
    if any(receipt.get(key) != expected for key, expected in counts.items()):
        raise WorkflowV2Error("package receipt counts do not match the package")


def _validate_view(
    view: Mapping[str, Any],
    manifest: Mapping[str, Any],
    root: Path,
    inventory_by_path: Mapping[str, Mapping[str, Any]],
    bar_evidence: Mapping[str, Any] | None = None,
) -> None:
    sources_value = view.get("sources")
    events_value = view.get("events")
    markers_value = view.get("markers")
    manifest_events_value = manifest.get("events")
    manifest_sources_value = manifest.get("sources")
    tracks_value = view.get("tracks")
    # An attested source must not silently become a bare still or an ordinary
    # PDF sequence. No article image-sequence native route is qualified yet.
    if isinstance(manifest_events_value, list) and any(
        isinstance(event, Mapping) and "articleFrameComposite" in event
        for event in manifest_events_value
    ):
        raise WorkflowV2Error(
            "Article frame sequences await exact-clock native qualification"
        )
    if not all(
        isinstance(value, list)
        for value in (
            sources_value,
            events_value,
            markers_value,
            manifest_events_value,
            manifest_sources_value,
            tracks_value,
        )
    ):
        raise WorkflowV2Error("delivery view arrays are malformed")

    renamed_still_source_ids: set[str] = set()
    quote_box_source_ids: set[str] = set()
    for event in cast(list[Any], manifest_events_value):
        if not isinstance(event, Mapping) or event.get("kind") not in {
            "primary_visual",
            "overlay_visual",
        }:
            if isinstance(event, Mapping) and event.get("kind") in {
                "quote_box",
                "lower_third",
                "table",
                "still_credit",
                "wall_of_text",
            }:
                event_id = event.get("eventId")
                if isinstance(event_id, str):
                    quote_box_source_ids.add(event_id)
            continue
        treatment = event.get("pictureTreatment")
        provenance = event.get("provenance")
        if (
            isinstance(treatment, Mapping)
            and treatment.get("kind") == "still_frame"
            and ("imageMotion" in treatment or "background" in treatment)
            and isinstance(provenance, Mapping)
            and isinstance(provenance.get("sourceId"), str)
        ):
            renamed_still_source_ids.add(cast(str, provenance["sourceId"]))

    pdf_events = {
        event.get("eventId"): event
        for event in cast(list[Any], manifest_events_value)
        if isinstance(event, Mapping) and is_pdf_event(event)
    }
    source_by_id: dict[str, Mapping[str, Any]] = {}
    for source_value in cast(list[Any], sources_value):
        source = _closed(
            source_value, {"id", "kind", "path", "contentHash"}, "delivery source"
        )
        source_id = source["id"]
        if not isinstance(source_id, str) or not source_id or source_id in source_by_id:
            raise WorkflowV2Error("delivery source identities are invalid or repeated")
        kind = source["kind"]
        if source_id in pdf_events:
            _validate_pdf_source(source, pdf_events[source_id], inventory_by_path)
            source_by_id[source_id] = source
            continue
        if kind not in {"video", "audio", "still"}:
            raise WorkflowV2Error("delivery source kind is unsupported")
        relative = _safe_relative(source["path"], "delivery source path")
        parts = PurePosixPath(relative).parts
        expected_area = "Narration" if kind == "audio" else "Resolved"
        source_basename = PurePosixPath(parts[2]).name if len(parts) == 3 else ""
        # Preserve the attested legacy names. Newly derived stills with motion
        # or a baked background use an alphabet-only UUID stem, since Resolve
        # treats ANY decimal run in a PNG filename as a numbered sequence.
        safe_name = source_basename.startswith(source_id + ".") or (
            (
                source_id in renamed_still_source_ids
                and kind == "still"
                and (
                    source_basename.startswith(source_id + "-still.")
                    or source_basename.startswith(
                        native_image_motion.native_still_stem(source_id) + "."
                    )
                )
            )
            or (
                source_id in quote_box_source_ids
                and kind == "still"
                and source_basename
                == f"{native_image_motion.native_still_stem(source_id)}.png"
            )
        )
        if (
            len(parts) != 3
            or parts[0] != "Media"
            or parts[1] != expected_area
            or not safe_name
        ):
            raise WorkflowV2Error(
                "delivery source path is outside its pinned media folder"
            )
        item = inventory_by_path.get(relative)
        content_hash = _content_hash(source["contentHash"], "delivery source hash")
        if item is None or content_hash != "sha256:" + cast(str, item["sha256"]):
            raise WorkflowV2Error("delivery source bytes do not match the inventory")
        source_by_id[source_id] = source

    manifest_sources = cast(list[Mapping[str, Any]], manifest_sources_value)
    manifest_source_ids = {
        source.get("id") for source in manifest_sources if isinstance(source, Mapping)
    }
    tracks = cast(list[Mapping[str, Any]], tracks_value)
    track_by_id: dict[str, Mapping[str, Any]] = {}
    slots: set[tuple[str, int]] = set()
    for track_value in tracks:
        if not isinstance(track_value, Mapping):
            raise WorkflowV2Error("delivery track record is malformed")
        if set(track_value) != {"id", "kind", "index", "name"}:
            raise WorkflowV2Error("delivery track has unsupported fields")
        track_id, kind, index, name = (
            track_value.get("id"),
            track_value.get("kind"),
            track_value.get("index"),
            track_value.get("name"),
        )
        if (
            not isinstance(track_id, str)
            or not track_id
            or track_id in track_by_id
            or kind not in {"video", "audio", "subtitle"}
            or not _positive_int(index)
            or not isinstance(name, str)
            or not name
            or (kind, index) in slots
        ):
            raise WorkflowV2Error("delivery track identity or slot is invalid")
        track_by_id[track_id] = track_value
        slots.add((cast(str, kind), index))

    manifest_events = cast(list[Mapping[str, Any]], manifest_events_value)
    manifest_by_id: dict[str, Mapping[str, Any]] = {}
    for event in manifest_events:
        event_id = event.get("eventId") if isinstance(event, Mapping) else None
        if not isinstance(event_id, str) or not event_id or event_id in manifest_by_id:
            raise WorkflowV2Error("manifest event identities are invalid or repeated")
        manifest_by_id[event_id] = event
    bar_evidence_by_id: dict[str, Mapping[str, Any]] = {}
    if bar_evidence is not None:
        if (
            set(bar_evidence)
            != {
                "schemaVersion",
                "buildId",
                "manifestId",
                "detectorVersion",
                "thresholdsHash",
                "events",
            }
            or bar_evidence.get("schemaVersion") != "encoded-bars-evidence/v1"
            or bar_evidence.get("buildId") != manifest.get("buildId")
            or bar_evidence.get("manifestId") != manifest.get("id")
            or not isinstance(bar_evidence.get("events"), list)
        ):
            raise WorkflowV2Error("bar-removal evidence identity is invalid")
        for row in cast(list[Any], bar_evidence["events"]):
            if not isinstance(row, Mapping):
                raise WorkflowV2Error("bar-removal evidence event is malformed")
            event_id = row.get("eventId")
            record_hash = row.get("recordHash")
            if (
                not isinstance(event_id, str)
                or event_id in bar_evidence_by_id
                or not isinstance(record_hash, str)
                or not _CONTENT_HASH.fullmatch(record_hash)
            ):
                raise WorkflowV2Error("bar-removal evidence identity is invalid")
            unsigned_row = {
                key: value for key, value in row.items() if key != "recordHash"
            }
            expected_record_hash = "sha256:" + _digest(
                _canonical_json(unsigned_row).encode("utf-8")
            )
            if record_hash != expected_record_hash:
                raise WorkflowV2Error("bar-removal evidence hash differs")
            bar_evidence_by_id[event_id] = row
        expected_bar_ids = {
            event_id
            for event_id, event in manifest_by_id.items()
            if "encodedBars" in event
        }
        if set(bar_evidence_by_id) != expected_bar_ids:
            raise WorkflowV2Error("bar-removal evidence does not match manifest intent")
    expected_media_events = {
        event_id: event
        for event_id, event in manifest_by_id.items()
        if event.get("kind") != "script_marker"
    }
    actual_event_ids: set[str] = set()
    occupied: dict[str, list[tuple[int, int]]] = {}
    manifest_timeline = cast(Mapping[str, Any], manifest["timeline"])
    timeline_start = manifest_timeline.get("startFrame")
    timeline_duration = manifest_timeline.get("durationFrames")
    if timeline_start != 0 or not _positive_int(timeline_duration):
        raise WorkflowV2Error(
            "delivery requires a frame-zero timeline with positive duration"
        )

    for event_value in cast(list[Any], events_value):
        event_id_hint = (
            event_value.get("id") if isinstance(event_value, Mapping) else None
        )
        original_hint = (
            manifest_by_id.get(event_id_hint)
            if isinstance(event_id_hint, str)
            else None
        )
        expected_event_keys = {
            "id",
            "kind",
            "sourceId",
            "trackId",
            "trackKind",
            "recordRange",
            "sourceRange",
            "v2Event",
            "gainDb",
            "pictureTreatment",
        }
        if isinstance(original_hint, Mapping) and "encodedBars" in original_hint:
            expected_event_keys.add("barRemoval")
        event = _closed(
            event_value,
            expected_event_keys
            | (
                {"musicTreatment"}
                if isinstance(event_value, Mapping)
                and event_value.get("kind") in {"music", "row_audio"}
                else set()
            ),
            "delivery event",
        )
        event_id = event["id"]
        if not isinstance(event_id, str) or event_id in actual_event_ids:
            raise WorkflowV2Error("delivery event identities are invalid or repeated")
        actual_event_ids.add(event_id)
        original = manifest_by_id.get(event_id)
        if (
            original is None
            or original.get("kind") == "script_marker"
            or event["v2Event"] != original
        ):
            raise WorkflowV2Error("delivery event no longer matches the v2 manifest")
        if "encodedBars" in original:
            evidence_row = bar_evidence_by_id.get(event_id)
            removal = event.get("barRemoval")
            if evidence_row is None or not isinstance(removal, Mapping):
                raise WorkflowV2Error("delivery event lacks frozen bar-removal outcome")
            decision = evidence_row.get("decision")
            if not isinstance(decision, Mapping) or removal.get(
                "detectionHash"
            ) != evidence_row.get("recordHash"):
                raise WorkflowV2Error(
                    "delivery event bar-removal evidence hash differs"
                )
            if decision.get("decision") == "apply":
                removal = _closed(
                    removal,
                    {"decision", "zoom", "pan", "tilt", "detectionHash"},
                    "bar-removal delivery decision",
                )
                if (
                    removal.get("decision") != "apply"
                    or removal.get("zoom") != decision.get("zoom")
                    or removal.get("pan") != 0
                    or removal.get("tilt") != 0
                ):
                    raise WorkflowV2Error(
                        "bar-removal transform is not centered and uniform"
                    )
            else:
                removal = _closed(
                    removal,
                    {"decision", "reason", "detectionHash"},
                    "bar-removal delivery decision",
                )
                if removal.get("decision") != "skip" or removal.get(
                    "reason"
                ) != decision.get("reason"):
                    raise WorkflowV2Error("bar-removal skip differs from its evidence")
        elif "barRemoval" in event:
            raise WorkflowV2Error(
                "delivery event has an unrequested bar-removal transform"
            )
        if event["kind"] != original.get("kind"):
            raise WorkflowV2Error("delivery event kind differs from its v2 source")
        track_id = event["trackId"]
        track_kind = event["trackKind"]
        track = track_by_id.get(track_id) if isinstance(track_id, str) else None
        if (
            track is None
            or track.get("kind") != track_kind
            or track_kind not in {"video", "audio"}
        ):
            raise WorkflowV2Error("delivery event points to an unsupported track")
        record_start, record_duration = _frame_range(
            event["recordRange"], "delivery record range"
        )
        if record_start + record_duration > timeline_duration:
            raise WorkflowV2Error("delivery event exceeds timeline bounds")
        original_record = _manifest_range(
            original.get("recordRange"), "manifest record range"
        )
        if (record_start, record_duration) != original_record:
            raise WorkflowV2Error("delivery record range differs from the v2 event")
        source_id = event["sourceId"]
        delivery_source = (
            source_by_id.get(source_id) if isinstance(source_id, str) else None
        )
        if delivery_source is None:
            raise WorkflowV2Error("delivery event refers to a missing source")
        event_kind = event["kind"]
        picture = original.get("pictureTreatment")
        if event["pictureTreatment"] != picture:
            raise WorkflowV2Error(
                "delivery picture treatment differs from the v2 event"
            )
        if event_kind in {"music", "row_audio"}:
            music = original.get("music")
            manifest_source_record = next(
                (
                    source
                    for source in manifest_sources
                    if isinstance(source, Mapping) and source.get("id") == source_id
                ),
                None,
            )
            frozen = (
                manifest_source_record.get("musicAudio")
                if isinstance(manifest_source_record, Mapping)
                else None
            )
            pinned = frozen.get("source") if isinstance(frozen, Mapping) else None
            role = original.get("trackRole")
            if (
                track_kind != "audio"
                or role not in SOUND_LANES
                or (role == "music") is not (event_kind == "music")
                or track.get("index") not in SOUND_LANES.values()
                or track_id != original.get("trackId")
                or delivery_source.get("kind") != "audio"
                or picture is not None
                or not isinstance(music, Mapping)
                or event.get("musicTreatment") != music
                or event["gainDb"] != music.get("gainDb")
                or not isinstance(pinned, Mapping)
                or pinned.get("contentHash") != delivery_source.get("contentHash")
                or not isinstance(music.get("audioHash"), str)
                or music["audioHash"] != pinned.get("contentHash")
                or not isinstance(original.get("provenance"), Mapping)
                or original["provenance"].get("sourceId") != source_id
            ):
                raise WorkflowV2Error(
                    "a sound must be bound exclusively to signed audio A5-A8"
                )
        elif event_kind == "source_audio":
            if "musicTreatment" in event:
                raise WorkflowV2Error("source audio cannot carry a music treatment")
            if track_kind != "audio" or delivery_source.get("kind") != "audio":
                raise WorkflowV2Error(
                    "source audio is not isolated to an audio-only track"
                )
            audio = original.get("audio")
            gain = audio.get("gainDb") if isinstance(audio, Mapping) else None
            policy = audio.get("audioPolicy") if isinstance(audio, Mapping) else None
            if (
                gain not in {-18, -0.1, 0}
                or event["gainDb"] != gain
                or (policy, gain) not in {("quiet", -18), ("full", -0.1), ("full", 0)}
            ):
                raise WorkflowV2Error("source audio gain policy is unsupported")
            if source_id != event_id:
                raise WorkflowV2Error("source audio identity is not event-scoped")
        else:
            if "musicTreatment" in event:
                raise WorkflowV2Error("non-music event carries a music treatment")
            if event["gainDb"] is not None:
                raise WorkflowV2Error("non-source-audio event declares an audio gain")
            if track_kind != ("audio" if event_kind == "narration" else "video"):
                raise WorkflowV2Error("delivery event uses the wrong native media type")
            provenance = original.get("provenance")
            provenance_source = (
                provenance.get("sourceId") if isinstance(provenance, Mapping) else None
            )
            if event_kind == "placeholder":
                if source_id != event_id or delivery_source.get("kind") != "still":
                    raise WorkflowV2Error("slate identity is not event-scoped")
                if isinstance(picture, Mapping) and picture.get("kind") == "still":
                    reference = picture.get("reference")
                    reference_hash = (
                        reference.get("contentHash")
                        if isinstance(reference, Mapping)
                        else None
                    )
                    if _content_hash(
                        reference_hash, "placeholder reference hash"
                    ) != delivery_source.get("contentHash"):
                        raise WorkflowV2Error(
                            "placeholder bytes differ from the authored reference"
                        )
            elif event_kind in {"still_credit", "wall_of_text"}:
                field = "wallOfText" if event_kind == "wall_of_text" else "stillCredit"
                if (
                    source_id != event_id
                    or delivery_source.get("kind") != "still"
                    or not isinstance(original.get(field), Mapping)
                    or not isinstance(provenance, Mapping)
                    or provenance.get("sourceId") is not None
                ):
                    raise WorkflowV2Error(
                        "generated still carrier identity or values are invalid"
                    )
            elif event_kind in {"quote_box", "lower_third", "table"}:
                field = {
                    "quote_box": "quoteBox",
                    "lower_third": "lowerThird",
                    "table": "table",
                }[event_kind]
                title = original.get(field)
                if (
                    source_id != event_id
                    or delivery_source.get("kind") != "still"
                    or not isinstance(title, Mapping)
                    or not isinstance(original.get("provenance"), Mapping)
                    or original["provenance"].get("sourceId") is not None
                ):
                    raise WorkflowV2Error(
                        f"{event_kind} identity or values are invalid"
                    )
                if event_kind == "table":
                    if (
                        track.get("index") != 4
                        or track_id != original.get("trackId")
                        or original.get("trackRole") != "overlay"
                        or original.get("sourceRange") is not None
                        or picture is not None
                        or record_duration < table_native.TABLE_MINIMUM_FRAMES
                    ):
                        raise WorkflowV2Error("Table must be a source-free V4 title")
                    try:
                        table_native.validate_table_snapshot(title)
                    except table_native.TableNativeError as error:
                        raise WorkflowV2Error(str(error)) from error
            elif is_pdf_event(original):
                if source_id != event_id or _frame_range(
                    event["sourceRange"], "PDF source range"
                ) != (
                    0,
                    record_duration,
                ):
                    raise WorkflowV2Error("PDF pictures do not cover their own event")
            elif provenance_source is not None:
                if (
                    source_id != provenance_source
                    or source_id not in manifest_source_ids
                ):
                    raise WorkflowV2Error(
                        "delivery source identity differs from the manifest"
                    )
                manifest_source_record = next(
                    source
                    for source in manifest_sources
                    if isinstance(source, Mapping) and source.get("id") == source_id
                )
                expected_hash = manifest_source_record.get("deliveredHash")
                if expected_hash is None:
                    narration = manifest_source_record.get("narrationAudio")
                    expected_hash = (
                        narration.get("audioHash")
                        if isinstance(narration, Mapping)
                        else None
                    )
                if (
                    expected_hash is not None
                    and delivery_source.get("contentHash") != expected_hash
                ):
                    raise WorkflowV2Error(
                        "delivery source bytes differ from the manifest binding"
                    )
            elif event_kind != "narration":
                raise WorkflowV2Error("visual event has no manifest source binding")
            elif source_id not in manifest_source_ids:
                raise WorkflowV2Error(
                    "narration source identity differs from the manifest"
                )

        if not _picture_supported(
            event_kind, picture, cast(str, delivery_source["kind"])
        ):
            raise WorkflowV2Error("delivery picture treatment is not supported safely")

        source_range = event["sourceRange"]
        if source_range is not None:
            source_start, source_duration = _frame_range(
                source_range, "delivery source range"
            )
            if source_start + source_duration <= source_start:
                raise WorkflowV2Error("delivery source range is invalid")
            if event_kind == "source_audio":
                # Native source-audio ranges use the timeline-frame projection;
                # sample counts remain only in the preserved v2 event metadata.
                if (
                    source_start + source_duration > 9_007_199_254_740_991
                    or source_duration != record_duration
                ):
                    raise WorkflowV2Error(
                        "source audio range differs from safe timeline counters"
                    )
            elif event_kind in {"still_credit", "wall_of_text", "table"}:
                if source_start != 0 or source_duration != record_duration:
                    raise WorkflowV2Error(
                        "generated still carrier hold differs from its record duration"
                    )
            elif isinstance(picture, Mapping) and picture.get("kind") == "still_frame":
                if source_duration != record_duration:
                    raise WorkflowV2Error(
                        "still-frame hold range differs from its record duration"
                    )
            elif original.get("sourceRange") is not None and (
                (source_start, source_duration)
                != _manifest_range(original["sourceRange"], "manifest source range")
            ):
                raise WorkflowV2Error("delivery source range differs from the v2 event")
        elif event_kind in {
            "source_audio",
            "placeholder",
            "quote_box",
            "lower_third",
            "table",
            "still_credit",
            "wall_of_text",
            "music",
            "row_audio",
        }:
            raise WorkflowV2Error("delivery event has no native source range")

        occupied.setdefault(cast(str, track_id), []).append(
            (record_start, record_start + record_duration)
        )

    if actual_event_ids != set(expected_media_events):
        raise WorkflowV2Error("delivery events do not cover the manifest placements")
    used_sources = {
        cast(str, event["sourceId"])
        for event in cast(list[Mapping[str, Any]], events_value)
    }
    if used_sources != set(source_by_id):
        raise WorkflowV2Error(
            "delivery source inventory does not match event references"
        )

    for intervals in occupied.values():
        intervals.sort()
        if any(current[0] < previous[1] for previous, current in pairwise(intervals)):
            raise WorkflowV2Error("delivery events collide on a native track")

    marker_values = cast(list[Any], markers_value)
    marker_ids: set[str] = set()
    marker_frames: set[int] = set()
    expected_markers = {
        event_id: event
        for event_id, event in manifest_by_id.items()
        if event.get("kind") == "script_marker"
    }
    for marker_value in marker_values:
        marker = _closed(
            marker_value,
            {"id", "frame", "color", "name", "note", "provenance"},
            "delivery marker",
        )
        marker_id, frame = marker["id"], marker["frame"]
        original = (
            expected_markers.get(marker_id) if isinstance(marker_id, str) else None
        )
        if (
            not isinstance(marker_id, str)
            or marker_id in marker_ids
            or original is None
            or marker["provenance"] != original
            or not _nonnegative_int(frame)
            or frame >= timeline_duration
            or frame in marker_frames
            or marker["color"] not in _MARKER_COLORS
            or not isinstance(marker["name"], str)
            or not marker["name"]
            or not isinstance(marker["note"], str)
        ):
            raise WorkflowV2Error("delivery marker is invalid or collides")
        record_start, _ = _manifest_range(
            original.get("recordRange"), "script marker range"
        )
        if frame != record_start:
            raise WorkflowV2Error("delivery marker frame differs from its v2 event")
        marker_ids.add(marker_id)
        marker_frames.add(frame)
    if marker_ids != set(expected_markers):
        raise WorkflowV2Error("delivery markers do not cover script-marker events")

    _validate_composition(manifest, view, track_by_id)


def _validate_pdf_source(
    source: Mapping[str, Any],
    event: Mapping[str, Any],
    inventory_by_path: Mapping[str, Mapping[str, Any]],
) -> None:
    """The picture list is this event's own, and every file it names is attested."""

    def attested(path: str) -> str:
        item = inventory_by_path.get(path)
        if item is None:
            raise WorkflowV2Error("a PDF picture or mask is missing from the package")
        return "sha256:" + cast(str, item["sha256"])

    try:
        files = pdf_files(event)
        fills = [attested(path) for path in fill_paths(event)]
        path = pictures_path(event)
        listed = pictures_bytes(event, fills[0] if fills else "")
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise WorkflowV2Error("PDF event pictures are malformed") from error
    content_hash = "sha256:" + _digest(listed)
    if (
        source["kind"] != PICTURES_KIND
        or source["path"] != path
        or source["contentHash"] != content_hash
        or attested(path) != content_hash
        or len(set(fills)) > 1
        or any(attested(relative) != digest for digest, relative in files.values())
    ):
        raise WorkflowV2Error("PDF event pictures differ from its frozen delivery")


def _picture_supported(event_kind: object, picture: object, source_kind: str) -> bool:
    if source_kind == PICTURES_KIND:
        return event_kind in {"primary_visual", "overlay_visual"}
    if picture is None:
        return event_kind != "placeholder" and (
            source_kind in {"video", "audio"}
            or (
                event_kind
                in {"quote_box", "lower_third", "table", "still_credit", "wall_of_text"}
                and source_kind == "still"
            )
        )
    if not isinstance(picture, Mapping):
        return False
    kind = picture.get("kind")
    if kind == "still_frame":
        return source_kind == "still" and picture.get("framingPolicy") in {
            "contain",
            "cover",
            "native",
        }
    if kind == "still":
        composition = picture.get("composition")
        return (
            source_kind in {"video", "still"}
            and isinstance(composition, Mapping)
            and composition.get("framingPolicy") == "contain"
            and composition.get("horizontalAlignment") == "center"
            and composition.get("verticalAlignment") == "center"
            and composition.get("backgroundColor") == "#000000"
            and composition.get("motionPreset") == "none"
            and (
                "presenterCrop" not in composition
                or valid_crop(composition["presenterCrop"])
            )
        )
    if kind == "slate":
        return (
            source_kind in {"still", "video"}
            and picture.get("purpose") in {"intentional", "undefined", "unresolved"}
            and isinstance(picture.get("text"), str)
        )
    return False


def _native_treatment_supported(
    event: Mapping[str, Any], source: Mapping[str, Any]
) -> bool:
    """Whether the current Resolve writer can realize this treatment."""
    if source.get("kind") == PICTURES_KIND:
        return False
    picture = event.get("pictureTreatment")
    if not isinstance(picture, Mapping):
        return True
    kind = picture.get("kind")
    if kind == "slate":
        # Only an intentional, package-verified static slate can take the
        # native still path. Preview slates never become deliverable pictures.
        return (
            event.get("kind") == "placeholder"
            and picture.get("purpose") == "intentional"
            and source.get("kind") == "still"
        )
    if kind == "still_frame":
        if "imageMotion" in picture:
            # A motion-bearing package takes the *whole-timeline* native OTIO
            # route. The independent package writer already refuses geometry
            # without a source/profile-specific Studio qualification.
            return (
                source.get("kind") == "still"
                and picture.get("framingPolicy") in {"contain", "cover"}
                and isinstance(picture.get("imageMotion"), Mapping)
            )
        # Resolve currently maps contain only; cover/native need separately
        # verified property mappings before creation.
        return picture.get("framingPolicy") == "contain"
    if kind == "still":
        return source.get("kind") in {"video", "still"}
    return False


def _has_image_motion(view: Mapping[str, Any]) -> bool:
    return any(
        isinstance(event.get("pictureTreatment"), Mapping)
        and "imageMotion" in event["pictureTreatment"]
        for event in cast(list[Mapping[str, Any]], view["events"])
    )


def _requires_native_otio(view: Mapping[str, Any]) -> bool:
    # Quote graphics can use direct placement when picture and audio allow it.
    return _has_image_motion(view) or any(
        event.get("kind") in _SOUND_KINDS
        for event in cast(list[Mapping[str, Any]], view["events"])
    )


def _native_source_audio_profile_qualified(
    timeline: Mapping[str, Any],
    view: Mapping[str, Any],
    *,
    allow_fractional_native: bool,
    existing_project: str | None,
    native_otio: bool,
) -> bool:
    """Admit only full source-audio pairs on the new fractional direct route."""
    if (
        allow_fractional_native is not True
        or existing_project is not None
        or native_otio
        or _frame_rate(timeline) != _QUALIFIED_FRACTIONAL_RATE
    ):
        return False

    sources = {source["id"]: source for source in view["sources"]}
    events = view["events"]
    source_audio_events = [event for event in events if event["kind"] == "source_audio"]
    if not source_audio_events:
        return False

    paired_visual_ids: set[str] = set()
    for audio_event in source_audio_events:
        source = sources[audio_event["sourceId"]]
        original = audio_event["v2Event"]
        record_range = audio_event["recordRange"]
        source_range = audio_event["sourceRange"]
        provenance = original["provenance"]
        video_source_id = provenance.get("sourceId")
        video_source = sources.get(video_source_id)
        audio_path = source["path"]
        if (
            audio_event["sourceId"] != audio_event["id"]
            or source["kind"] != "audio"
            or not isinstance(audio_path, str)
            or not audio_path.endswith(".wav")
            or not isinstance(source.get("contentHash"), str)
            or not isinstance(video_source, Mapping)
            or video_source.get("kind") != "video"
            or provenance.get("deliveredSourceHash") != video_source.get("contentHash")
            or any(
                provenance.get(key) is not None
                for key in ("sequenceId", "slotId", "overlayEventId")
            )
            or source_range["startFrame"] != 0
            or source_range["durationFrames"] != record_range["durationFrames"]
        ):
            return False

        matching_visuals = [
            event
            for event in events
            if event["kind"] == "primary_visual"
            and event["sourceId"] == video_source_id
            and event["recordRange"] == record_range
            and event["sourceRange"]["startFrame"] == 0
            and event["sourceRange"].get("durationFrames")
            == record_range["durationFrames"]
            and event["v2Event"]["trackRole"] == "primary_root"
            and all(
                event["v2Event"]["provenance"].get(key) is None
                for key in ("sequenceId", "slotId", "overlayEventId")
            )
        ]
        if len(matching_visuals) != 1:
            return False
        visual_id = matching_visuals[0].get("id")
        if not isinstance(visual_id, str) or visual_id in paired_visual_ids:
            return False
        paired_visual_ids.add(visual_id)
    return True


def _source_audio_24fps_candidate(
    package: VerifiedPackageV2,
    *,
    existing_project: str | None,
    native_otio: bool,
    external_scripting: str | None,
    qualified_route: object | None,
) -> tuple[str, ...] | None:
    """Check signed 24 fps geometry independently of native qualification.

    Only the mono 48 kHz exact-frame profile is staged. A measured runtime
    identity/effect/gain profile is still required before any Resolve writes.
    """
    manifest, view = package.manifest, package.view
    if (
        _frame_rate(view["timeline"]) != (24, 1)
        or (
            view["timeline"]["startFrame"],
            view["timeline"]["width"],
            view["timeline"]["height"],
        )
        != (0, 1920, 1080)
        or existing_project is not None
        or native_otio
        or external_scripting != "Local"
        or qualified_route is not QUALIFIED_CLI_ROUTE
        or package.intro_outro
        or any(
            e.get("barRemoval", {}).get("decision") == "apply" for e in view["events"]
        )
        or any(
            e["kind"] not in {"primary_visual", "narration", "source_audio"}
            or e.get("pictureTreatment") is not None
            for e in view["events"]
        )
        or any(s["kind"] not in {"video", "audio"} for s in view["sources"])
        or any(
            s["narrationAudio"]["channels"] != 1
            for s in manifest["sources"]
            if s.get("narrationAudio") is not None
        )
    ):
        return None
    plans = manifest.get("transitions", [])
    if not plans and not package.swish_cut:
        return None
    applied = [p for p in plans if p["disposition"] == "apply"]
    if any("outgoingEventId" not in p for p in applied):
        return None
    effects = tuple(
        sorted(
            {
                "Edge Wipe"
                if is_edge_wipe(p)
                else "Swish"
                if is_swish(p)
                else "Cross Dissolve"
                for p in applied
            }
        )
    )
    if not effects:
        effects = ("Cut",)
    if any(is_edge_wipe(p) for p in applied) and any(
        not is_edge_wipe(p) for p in applied
    ):
        return None
    sources = {s["id"]: s for s in view["sources"]}
    bindings = {b["requirementKey"]: b for b in manifest["preparationBindings"]}
    used_visuals: set[str] = set()
    gains: set[str] = set()
    try:
        receipt = _read_package_json(
            package.root, f"Builds/{manifest['buildId']}/package-verification.json"
        )
        for event in view["events"]:
            if event["kind"] != "source_audio":
                continue
            original = event["v2Event"]
            audio = original["audio"]
            provenance = original["provenance"]
            mapping = original["sourceTimeMapping"]
            (stream,) = mapping["sourceFrameMap"]["sourceAudioStreamMappings"]
            record_range = event["recordRange"]
            source_range = event["sourceRange"]
            source = sources[event["sourceId"]]
            video = sources[provenance["sourceId"]]
            if (
                event["id"] != event["sourceId"]
                or source["kind"] != "audio"
                or not source["path"].endswith(".wav")
                or video["kind"] != "video"
                or provenance["deliveredSourceHash"] != video["contentHash"]
                or original["trackRole"] != "source_audio"
                or audio["audioPolicy"] != "full"
                or audio["gainDb"] not in (0, -0.1)
                or event["gainDb"] != audio["gainDb"]
                or stream["sampleRate"] != 48000
                or stream["streamIndex"] != audio["streamIndex"]
                or stream["audioHash"] != audio["audioHash"]
                or provenance["originalSourceHash"] != audio["audioHash"]
                or any(
                    provenance.get(k) is not None
                    for k in ("sequenceId", "slotId", "overlayEventId")
                )
                or source_range["durationFrames"] != record_range["durationFrames"]
            ):
                return None
            matches = [
                e
                for e in view["events"]
                if e["kind"] == "primary_visual"
                and e["sourceId"] == video["id"]
                and e["recordRange"] == record_range
                and e["sourceRange"]["durationFrames"] == record_range["durationFrames"]
                and e["v2Event"]["trackRole"] == "primary_root"
                and e["v2Event"]["sourceTimeMapping"] == mapping
                and e["v2Event"]["preparationBindingHash"]
                == original["preparationBindingHash"]
                and all(
                    e["v2Event"]["provenance"].get(k) == provenance.get(k)
                    for k in (
                        "blockId",
                        "payloadId",
                        "documentId",
                        "sourceId",
                        "sequenceId",
                        "slotId",
                        "overlayEventId",
                        "deliveredSourceHash",
                    )
                )
            ]
            if len(matches) != 1 or matches[0]["id"] in used_visuals:
                return None
            used_visuals.add(matches[0]["id"])
            records = [
                (key, pin)
                for key, pin in receipt["preparations"].items()
                if pin["bindingHash"] == original["preparationBindingHash"]
            ]
            if len(records) != 1:
                return None
            key, pin = records[0]
            prep_bytes = _read_regular(
                _package_path(package.root, pin["path"], "source audio preparation"),
                "source audio preparation",
                max_bytes=128 * 1024 * 1024,
            )
            if pin["receiptHash"] != "sha256:" + _digest(prep_bytes):
                return None
            prep = _strict_object(prep_bytes, "source audio preparation")
            binding = bindings[key]
            sidecar = prep["audio"]
            (probe,) = sidecar["probe"]["streams"]
            if (
                prep["binding"] != binding
                or prep["requirementKey"] != key
                or binding["mode"] != "verified_reuse"
                or binding["originalSource"]["contentHash"]
                != matches[0]["v2Event"]["provenance"]["originalSourceHash"]
                or binding["timeMapping"] != mapping
                or binding["verification"]["sourceAudio"]["status"] != "aligned"
                or binding["verification"]["deliveredHash"] != video["contentHash"]
                or sidecar["sourceAudioHash"] != audio["audioHash"]
                or sidecar["contentHash"] != source["contentHash"]
                or probe["codec_name"] != "pcm_s24le"
                or str(probe["sample_rate"]) != "48000"
                or probe["channels"] != 1
            ):
                return None
            sample_start, sample_duration = _manifest_range(
                audio["sampleRange"], "source audio samples"
            )

            # Independently derive both signed base starts from the preparation
            # clock. Reused picture and trimmed WAV do not share a local origin.
            def rational(value: Mapping[str, Any]) -> Fraction:
                return Fraction(value["numerator"], value["denominator"])

            frame_map = mapping["sourceFrameMap"]
            request = binding["requestedRange"]
            logical_time = rational(frame_map["loggedTimeAtPackageFrameZero"]) + (
                Fraction(
                    request["sourceInFrame"] - frame_map["packageFrameZeroLogicalFrame"]
                )
                / rational(mapping["sourceRate"])
            )
            video_start = (
                rational(mapping["deliveredOrigin"])
                + logical_time
                - rational(mapping["sourceOrigin"])
            ) * 24
            if (
                rational(mapping["sourceRate"]) != 24
                or rational(mapping["deliveredRate"]) != 24
                or rational(request["duration"]) * 24 != record_range["durationFrames"]
                or video_start != matches[0]["sourceRange"]["startFrame"]
                or (logical_time - rational(stream["loggedTimeAtPackageOrigin"]))
                * 48000
                != sample_start
                or sidecar["channels"] != 1
                or stream["probeHash"] != binding["originalSource"]["probeHash"]
                or binding["verification"]["sourceAudio"]["sampleRate"] != 48000
            ):
                return None
            with wave.open(
                str(_package_path(package.root, source["path"], "source audio WAV")),
                "rb",
            ) as wav:
                if (
                    wav.getnchannels() != 1
                    or wav.getsampwidth() != 3
                    or wav.getframerate() != 48000
                    or wav.getnframes() != sidecar["decodedSamples"]
                ):
                    return None
            first = sidecar["resampledFirstSample"]
            local_start = sample_start - first
            if (
                sample_start < sidecar["sourceFirstSample"]
                or sample_start + sample_duration > sidecar["sourceExclusiveSample"]
                or local_start != source_range["startFrame"] * 2000
                or sample_duration != source_range["durationFrames"] * 2000
                or local_start < 0
                or local_start + sample_duration > sidecar["decodedSamples"]
            ):
                return None
            gains.add(str(float(audio["gainDb"])))
    except (
        KeyError,
        TypeError,
        ValueError,
        OSError,
        AttributeError,
        ZeroDivisionError,
        wave.Error,
        EOFError,
    ):
        return None
    if not used_visuals:
        return None
    return (*effects, *sorted(gains))


def _native_otio_transport_tracks(view: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Derive required empty OTIO lanes for sparse V4/A5-A8 native imports."""
    tracks = [dict(track) for track in view["tracks"]]
    ids = {track["id"] for track in tracks}
    kinds = {event.get("kind") for event in view["events"]}
    highest_sound = highest_sound_lane(view)
    for event_kind, kind, prefix, target in (
        ("music", "audio", "A", max(5, highest_sound)),
        ("row_audio", "audio", "A", max(7, highest_sound)),
        ("quote_box", "video", "V", 4),
        ("lower_third", "video", "V", 4),
        ("table", "video", "V", 4),
        (
            "still_credit",
            "video",
            "V",
            max(
                (track["index"] for track in tracks if track["kind"] == "video"),
                default=0,
            ),
        ),
    ):
        if event_kind not in kinds:
            continue
        occupied = {track["index"] for track in tracks if track["kind"] == kind}
        for index in range(1, target):
            if index in occupied:
                continue
            track_id = f"vera-native-{prefix.lower()}{index}-pad"
            if track_id in ids:
                raise WorkflowV2Error(
                    f"native {prefix}{target} padding collides with a signed track ID"
                )
            tracks.append(
                {
                    "id": track_id,
                    "kind": kind,
                    "index": index,
                    "name": f"VERA Empty {prefix}{index}",
                }
            )
            ids.add(track_id)
    return tracks


def _native_otio_has_unqualified_plain_stills(view: Mapping[str, Any]) -> bool:
    """Never silently lose the Append route's contain/neutral still properties."""
    source_kinds = {source["id"]: source["kind"] for source in view["sources"]}
    return any(
        _uses_still_composition(event, source_kinds[event["sourceId"]])
        and event.get("kind")
        not in {"quote_box", "lower_third", "table", "still_credit"}
        and not (
            isinstance(event.get("pictureTreatment"), Mapping)
            and "imageMotion" in event["pictureTreatment"]
        )
        for event in view["events"]
    )


def _otio_frames(value: object, rate: float, label: str) -> int:
    if not isinstance(value, Mapping) or value.get("OTIO_SCHEMA") != "TimeRange.1":
        raise WorkflowV2Error(f"native OTIO {label} is not a time range")
    duration = value.get("duration")
    if (
        not isinstance(duration, Mapping)
        or duration.get("OTIO_SCHEMA") != "RationalTime.1"
    ):
        raise WorkflowV2Error(f"native OTIO {label} has no rational duration")
    frames = duration.get("value")
    source_rate = duration.get("rate")
    if (
        not isinstance(frames, (int, float))
        or isinstance(frames, bool)
        or not isinstance(source_rate, (int, float))
        or isinstance(source_rate, bool)
        or not math.isfinite(frames)
        or not math.isfinite(source_rate)
        or source_rate <= 0
    ):
        raise WorkflowV2Error(f"native OTIO {label} has invalid time values")
    output_frames = frames * rate / source_rate
    if (
        not math.isfinite(output_frames)
        or abs(output_frames - round(output_frames)) > 1e-6
    ):
        raise WorkflowV2Error(f"native OTIO {label} is not frame-aligned")
    return round(output_frames)


def _otio_start(value: object, label: str) -> int:
    if not isinstance(value, Mapping) or value.get("OTIO_SCHEMA") != "TimeRange.1":
        raise WorkflowV2Error(f"native OTIO {label} is not a time range")
    start = value.get("start_time")
    if not isinstance(start, Mapping) or start.get("OTIO_SCHEMA") != "RationalTime.1":
        raise WorkflowV2Error(f"native OTIO {label} has no rational start")
    number = start.get("value")
    if (
        not isinstance(number, (int, float))
        or isinstance(number, bool)
        or not math.isfinite(number)
        or abs(number - round(number)) > 1e-6
    ):
        raise WorkflowV2Error(f"native OTIO {label} has a non-frame start")
    return round(number)


def _refuse_pdf_pictures(view: Mapping[str, Any]) -> None:
    """One PDF shot is several clips. No native route has measured that yet."""
    if shows_pdf_pictures(view):
        raise WorkflowV2Error(NATIVE_REFUSAL)


def _verify_native_otio_plan(package: VerifiedPackageV2) -> Path:
    """Reject surprising tracks, effects, sources or gaps before touching Resolve.

    This is a stdlib injected-runtime check, not a replacement for the host's
    full OTIO/package verifier. Import only the *attested* file, never a rebuilt
    or substituted timeline. A failed import is not retried with Append.
    """
    manifest, view, root = package.manifest, package.view, package.root
    _refuse_pdf_pictures(view)
    path = _package_path(
        root, f"Builds/{manifest['buildId']}/timeline.otio", "native OTIO"
    )
    doc = _strict_object(
        _read_regular(path, "native OTIO", max_bytes=128 * 1024 * 1024), "native OTIO"
    )
    tracks = doc.get("tracks")
    meta = doc.get("metadata")
    identity = meta.get("vera") if isinstance(meta, Mapping) else None
    if (
        doc.get("OTIO_SCHEMA") != "Timeline.1"
        or not isinstance(tracks, Mapping)
        or tracks.get("OTIO_SCHEMA") != "Stack.1"
        or not isinstance(tracks.get("children"), list)
        or identity
        != {
            "schema_version": VIEW_SCHEMA_V2,
            "manifest_id": manifest["id"],
            "build_id": manifest["buildId"],
            "timeline": view["timeline"],
            "composition": view["composition"],
        }
    ):
        raise WorkflowV2Error("native OTIO build or timeline identity differs")
    expected_tracks = {
        track["id"]: track for track in _native_otio_transport_tracks(view)
    }
    expected_events = {event["id"]: event for event in view["events"]}
    sources = {source["id"]: source for source in view["sources"]}
    seen_tracks: set[str] = set()
    observed_track_order: list[str] = []
    seen_events: set[str] = set()
    rate_data = view["timeline"]["frameRate"]
    rate = rate_data["numerator"] / rate_data["denominator"]
    start = view["timeline"]["startFrame"]
    end = start + view["timeline"]["durationFrames"]
    for track in tracks["children"]:
        if not isinstance(track, Mapping) or track.get("OTIO_SCHEMA") != "Track.1":
            raise WorkflowV2Error("native OTIO has an unexpected track")
        metadata = track.get("metadata")
        identity = metadata.get("vera") if isinstance(metadata, Mapping) else None
        track_id = identity.get("track_id") if isinstance(identity, Mapping) else None
        expected = expected_tracks.get(track_id)
        if (
            expected is None
            or track_id in seen_tracks
            or identity
            != {
                "track_id": track_id,
                "track_kind": expected["kind"],
                "track_index": expected["index"],
            }
            or track.get("name") != expected["name"]
            or track.get("kind")
            != ("Video" if expected["kind"] == "video" else "Audio")
            or not isinstance(track.get("children"), list)
        ):
            raise WorkflowV2Error("native OTIO track identity/order differs")
        if not isinstance(track_id, str):
            raise WorkflowV2Error("native OTIO track ID must be a string")
        seen_tracks.add(track_id)
        observed_track_order.append(track_id)
        cursor = start
        for child in track["children"]:
            if not isinstance(child, Mapping):
                raise WorkflowV2Error("native OTIO track child is invalid")
            schema = child.get("OTIO_SCHEMA")
            if schema == "Gap.1":
                if _otio_start(child.get("source_range"), "gap") != 0:
                    raise WorkflowV2Error("native OTIO gap has a nonzero source start")
                cursor += _otio_frames(child.get("source_range"), rate, "gap")
                continue
            if schema != "Clip.2":
                raise WorkflowV2Error("native OTIO has an unexpected track item")
            meta = child.get("metadata")
            vera = meta.get("vera") if isinstance(meta, Mapping) else None
            event_id = vera.get("event_id") if isinstance(vera, Mapping) else None
            event = expected_events.get(event_id)
            if (
                not isinstance(vera, Mapping)
                or not isinstance(event_id, str)
                or event is None
                or event_id in seen_events
                or event["trackId"] != track_id
            ):
                raise WorkflowV2Error("native OTIO duplicates or substitutes an event")
            record = event["recordRange"]
            source = sources[event["sourceId"]]
            if (
                cursor != record["startFrame"]
                or vera.get("record_range") != record
                or vera.get("source_range") != event["sourceRange"]
                or vera.get("v2_event") != event["v2Event"]
                or vera.get("picture_treatment") != event["pictureTreatment"]
                or vera.get("music_treatment") != event.get("musicTreatment")
                or vera.get("gain_db") != event["gainDb"]
                or vera.get("source_id") != source["id"]
                or vera.get("source_kind") != source["kind"]
                or _otio_frames(child.get("source_range"), rate, "clip")
                != record["durationFrames"]
                or _otio_start(child.get("source_range"), "clip")
                != event["sourceRange"]["startFrame"]
            ):
                raise WorkflowV2Error("native OTIO event extent or provenance differs")
            references = child.get("media_references")
            ref = (
                references.get(child.get("active_media_reference_key"))
                if isinstance(references, Mapping)
                else None
            )
            ref_meta = ref.get("metadata") if isinstance(ref, Mapping) else None
            if (
                not isinstance(ref, Mapping)
                or ref.get("OTIO_SCHEMA") != "ExternalReference.1"
                or ref.get("target_url") != source["path"]
                or not isinstance(ref_meta, Mapping)
                or ref_meta.get("vera")
                != {
                    "source_id": source["id"],
                    "source_kind": source["kind"],
                    "content_hash": source["contentHash"],
                }
            ):
                raise WorkflowV2Error(
                    "native OTIO media reference differs from package"
                )
            treatment = event.get("pictureTreatment")
            has_motion = isinstance(treatment, Mapping) and "imageMotion" in treatment
            effects = child.get("effects")
            if not isinstance(effects, list) or len(effects) != (
                2 if has_motion else 0
            ):
                raise WorkflowV2Error("native OTIO effect inventory differs")
            if has_motion:
                proof = vera.get("motion_qualification")
                motion = treatment["imageMotion"]
                if not isinstance(proof, str) or _CONTENT_HASH.fullmatch(proof) is None:
                    raise WorkflowV2Error(
                        "native OTIO has no frozen motion qualification"
                    )
                for effect, kind in zip(effects, (59, 22), strict=True):
                    if (
                        not isinstance(effect, Mapping)
                        or effect.get("OTIO_SCHEMA") != "Effect.1"
                        or effect.get("effect_name") != "Resolve Effect"
                        or not isinstance(effect.get("metadata"), Mapping)
                        or effect["metadata"].get("Resolve_OTIO", {}).get("Type")
                        != kind
                    ):
                        raise WorkflowV2Error(
                            "native OTIO effect is not the qualified Resolve type"
                        )
                dynamic = effects[0]["metadata"]["Resolve_OTIO"]
                if dynamic.get("Enabled") is not (
                    motion.get("mode") == "native_dynamic_zoom"
                ):
                    raise WorkflowV2Error("native OTIO None/zoom state differs")
            elif isinstance(vera, Mapping) and "motion_qualification" in vera:
                raise WorkflowV2Error("native OTIO unexpected motion qualification")
            seen_events.add(event_id)
            cursor += record["durationFrames"]
        if cursor != end:
            raise WorkflowV2Error("native OTIO missing end gap or event")
    if seen_tracks != set(expected_tracks) or seen_events != set(expected_events):
        raise WorkflowV2Error("native OTIO has missing tracks or events")
    if any(event["kind"] in _SOUND_KINDS for event in view["events"]):
        kind_order = {"video": 0, "audio": 1, "subtitle": 2}
        expected_order = [
            track["id"]
            for track in sorted(
                expected_tracks.values(),
                key=lambda item: (kind_order[item["kind"]], item["index"]),
            )
        ]
        if observed_track_order != expected_order:
            raise WorkflowV2Error("native OTIO sound track order differs")
    markers = tracks.get("markers")
    if not isinstance(markers, list) or len(markers) != len(view["markers"]):
        raise WorkflowV2Error("native OTIO marker inventory differs")
    for actual, expected in zip(markers, view["markers"], strict=True):
        if (
            not isinstance(actual, Mapping)
            or actual.get("OTIO_SCHEMA") != "Marker.2"
            or not isinstance(actual.get("metadata"), Mapping)
            or actual["metadata"].get("vera") != expected
            or actual.get("name") != expected["name"]
            or _otio_start(actual.get("marked_range"), "marker")
            != expected["frame"] - start
        ):
            raise WorkflowV2Error("native OTIO script marker differs")
    return path


def _bind_native_otio_media_to_host(
    package: VerifiedPackageV2,
    signed_otio: Path,
    attestation: Path,
    attestation_sha256: str,
    edge_wipes: Sequence[Mapping[str, Any]] = (),
) -> tuple[Path, str]:
    """Derive one checked host-local OTIO from the unchanged signed package.

    The accepted v2 OTIO must retain relative media references for immutable,
    portable build identity. Installed Studio 21.1.1.10, however, can resolve
    a relative still URL to an unrelated same-named original media file, or
    omit the clip entirely. Its one-shot ImportTimelineFromFile needs an
    *absolute* package media URL. Change only those exact URLs in a separate
    immutable, host-specific import document; never modify the package.
    """
    if _verify_native_otio_plan(package) != signed_otio:
        raise WorkflowV2Error("native OTIO source changed before host binding")
    document = _strict_object(
        _read_regular(signed_otio, "attested native OTIO", max_bytes=128 * 1024 * 1024),
        "attested native OTIO",
    )
    track_stack = document.get("tracks")
    if not isinstance(track_stack, dict) or not isinstance(
        track_stack.get("children"), list
    ):
        raise WorkflowV2Error("native OTIO tracks changed before host binding")
    sources = {source["id"]: source for source in package.view["sources"]}
    events = {event["id"]: event for event in package.view["events"]}
    rebound_events: set[str] = set()
    for track in track_stack["children"]:
        if not isinstance(track, dict) or not isinstance(track.get("children"), list):
            raise WorkflowV2Error("native OTIO track changed before host binding")
        for clip in track["children"]:
            if not isinstance(clip, dict):
                raise WorkflowV2Error("native OTIO item changed before host binding")
            if clip.get("OTIO_SCHEMA") != "Clip.2":
                continue
            meta = clip.get("metadata")
            vera = meta.get("vera") if isinstance(meta, dict) else None
            event_id = vera.get("event_id") if isinstance(vera, dict) else None
            source_id = vera.get("source_id") if isinstance(vera, dict) else None
            event = events.get(event_id)
            source = sources.get(source_id)
            refs = clip.get("media_references")
            ref = (
                refs.get(clip.get("active_media_reference_key"))
                if isinstance(refs, dict)
                else None
            )
            if (
                not isinstance(event_id, str)
                or event_id in rebound_events
                or event is None
                or source is None
                or event["sourceId"] != source_id
                or not isinstance(ref, dict)
                or ref.get("target_url") != source["path"]
            ):
                raise WorkflowV2Error("native OTIO media binding changed before import")
            bound_media = _package_path(
                package.root, source["path"], "host-local native OTIO media"
            )
            ref["target_url"] = str(bound_media)
            rebound_events.add(event_id)
    if rebound_events != set(events):
        raise WorkflowV2Error("native OTIO host binding has missing events")

    if edge_wipes:
        document["metadata"]["Resolve_OTIO"] = {"Resolve OTIO Meta Version": "1.0"}
        # Resolve reads track order positionally and ignores VERA's track index.
        tracks = track_stack["children"]
        audio_index = 0
        for track in list(tracks):
            if track["kind"] == "Audio":
                # Match the measured stereo track / mono narration patch;
                # #2572 additionally requires a hash-bound mono WAV sidecar.
                track["metadata"]["Resolve_OTIO"] = {
                    "Audio Type": "Stereo",
                    "Locked": False,
                    "SoloOn": False,
                }
                for clip in track["children"]:
                    if clip["OTIO_SCHEMA"] == "Clip.2":
                        clip["metadata"]["Resolve_OTIO"] = {
                            "Channels": [{"Source Channel ID": 0, "Source Track ID": 0}]
                        }
                index = track["metadata"]["vera"]["track_index"]
                for missing in range(audio_index + 1, index):
                    padding = deepcopy(track)
                    padding["name"] = f"Audio {missing}"
                    del padding["metadata"]["vera"]
                    padding["children"] = [
                        {
                            "OTIO_SCHEMA": "Gap.1",
                            "name": "",
                            "metadata": {},
                            "effects": [],
                            "markers": [],
                            "source_range": {
                                "OTIO_SCHEMA": "TimeRange.1",
                                "start_time": {
                                    "OTIO_SCHEMA": "RationalTime.1",
                                    "rate": 24,
                                    "value": 0,
                                },
                                "duration": {
                                    "OTIO_SCHEMA": "RationalTime.1",
                                    "rate": 24,
                                    "value": package.view["timeline"]["durationFrames"],
                                },
                            },
                        }
                    ]
                    tracks.insert(tracks.index(track), padding)
                audio_index = index
        add_edge_wipes_to_otio(document, edge_wipes)

    content = (
        json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    ).encode("utf-8")
    if len(content) > 128 * 1024 * 1024:
        raise WorkflowV2Error("host-local native OTIO exceeds the accepted size")
    raw_id = _raw_hash(attestation_sha256, "native attestation digest")
    parent = _regular_absolute(
        attestation.parent, "native import destination", directory=True
    )
    if parent.is_relative_to(package.root):
        raise WorkflowV2Error("host-local native OTIO cannot alter the package")
    native_path = parent / f"native-bound-{raw_id}.otio"
    if native_path.exists() or native_path.is_symlink():
        if (
            _read_regular(
                native_path, "existing native import", max_bytes=128 * 1024 * 1024
            )
            != content
        ):
            raise WorkflowV2Error(
                "previous host-local native OTIO changed; no overwrite"
            )
    else:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        try:
            descriptor = os.open(native_path, flags, 0o600)
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
        except OSError as error:
            raise WorkflowV2Error(
                "could not bind native OTIO without overwrite"
            ) from error
    return native_path, _digest(content)


def _fractional_multiframe_still(
    event: Mapping[str, Any], manifest_source: object
) -> bool:
    picture = event.get("pictureTreatment")
    source_frame_map = (
        manifest_source.get("sourceFrameMap")
        if isinstance(manifest_source, Mapping)
        else None
    )
    decoded_frame_count = (
        source_frame_map.get("decodedPackageFrameCount")
        if isinstance(source_frame_map, Mapping)
        else None
    )
    return (
        isinstance(picture, Mapping)
        and picture.get("kind") in {"still", "still_frame"}
        and type(decoded_frame_count) is int
        and decoded_frame_count > 1
    )


def _uses_still_composition(event: Mapping[str, Any], source_kind: str) -> bool:
    picture = event.get("pictureTreatment")
    return source_kind == "still" or (
        isinstance(picture, Mapping) and picture.get("kind") in {"still", "still_frame"}
    )


def _validate_composition(
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    track_by_id: Mapping[str, Mapping[str, Any]],
) -> None:
    composition = manifest.get("composition")
    if (
        not isinstance(composition, Mapping)
        or composition.get("topology") != "primary_root_child_overlay"
    ):
        raise WorkflowV2Error("manifest composition topology is unsupported")
    if composition.get("rootContinuous") is not True:
        raise WorkflowV2Error("primary root track is not continuous")
    root_id = composition.get("primaryRootTrackId")
    root = track_by_id.get(root_id) if isinstance(root_id, str) else None
    if root is None or root.get("kind") != "video":
        raise WorkflowV2Error("primary root track is unavailable")
    roles: list[str] = [cast(str, root_id)]
    for key in ("childTrackIds", "overlayTrackIds"):
        track_ids = composition.get(key)
        if not isinstance(track_ids, list):
            raise WorkflowV2Error("composition track groups are malformed")
        for track_id in track_ids:
            track = track_by_id.get(track_id) if isinstance(track_id, str) else None
            if track is None or track.get("kind") != "video":
                raise WorkflowV2Error("composition track is not a video track")
            roles.append(cast(str, track_id))
    if len(roles) != len(set(roles)):
        raise WorkflowV2Error("composition track roles overlap")

    child_indices = [
        cast(int, track_by_id[track_id]["index"])
        for track_id in cast(list[str], composition["childTrackIds"])
    ]
    overlay_indices = [
        cast(int, track_by_id[track_id]["index"])
        for track_id in cast(list[str], composition["overlayTrackIds"])
    ]
    root_index = cast(int, root["index"])
    if child_indices and min(child_indices) <= root_index:
        raise WorkflowV2Error("child tracks must follow the primary root track")
    last_primary_index = max([root_index, *child_indices])
    if overlay_indices and min(overlay_indices) <= last_primary_index:
        raise WorkflowV2Error("overlay tracks must follow root and child tracks")
    timeline = cast(Mapping[str, Any], manifest["timeline"])
    duration = cast(int, timeline["durationFrames"])
    root_intervals = sorted(
        (
            event["recordRange"]["startFrame"],
            event["recordRange"]["startFrame"] + event["recordRange"]["durationFrames"],
        )
        for event in cast(list[Mapping[str, Any]], view["events"])
        if event["trackId"] == root_id
    )
    cursor = 0
    for start, end in root_intervals:
        if start != cursor:
            raise WorkflowV2Error("primary root track has a gap or overlap")
        cursor = end
    if cursor != duration:
        raise WorkflowV2Error("primary root track does not span the timeline")
    events_by_id = {
        cast(str, event["id"]): event
        for event in cast(list[Mapping[str, Any]], view["events"])
    }
    returns = composition.get("returns")
    if not isinstance(returns, list):
        raise WorkflowV2Error("composition return records are malformed")
    for item in returns:
        if (
            not isinstance(item, Mapping)
            or item.get("emitsNewSourceEvent") is not False
        ):
            raise WorkflowV2Error("composition return must reuse its root event")
        returned_event_id = item.get("rootEventId")
        event = (
            events_by_id.get(returned_event_id)
            if isinstance(returned_event_id, str)
            else None
        )
        record_frame = item.get("recordFrame")
        if event is not None:
            root_start, root_duration = _frame_range(
                event.get("recordRange"), "primary root event range"
            )
        else:
            root_start, root_duration = 0, 0
        if (
            event is None
            or event.get("trackId") != root_id
            or not _nonnegative_int(record_frame)
            or not root_start < record_frame < root_start + root_duration
        ):
            raise WorkflowV2Error(
                "composition return is not interior to its continuous root event"
            )


def _validate_semantics(manifest: Mapping[str, Any], view: Mapping[str, Any]) -> None:
    timeline = manifest.get("timeline")
    if not isinstance(timeline, Mapping) or timeline.get("startFrame") != 0:
        raise WorkflowV2Error("delivery requires a frame-zero timeline")
    rate = _frame_rate(timeline)
    if not _positive_int(timeline.get("width")) or not _positive_int(
        timeline.get("height")
    ):
        raise WorkflowV2Error("timeline dimensions are invalid")
    if not _positive_int(timeline.get("audioSampleRate")):
        raise WorkflowV2Error("timeline sample rate is invalid")
    # Keep the exact fractional rate available for read-only preflight even when
    # this caller has not qualified native creation for it.
    if rate not in _SUPPORTED_PACKAGE_RATES:
        raise WorkflowV2Error(
            "native delivery does not support this rational frame rate"
        )
    if view.get("timeline") != timeline:
        raise WorkflowV2Error("native view timeline differs from the manifest")


def _native_rate_supported(
    timeline: Mapping[str, Any], *, allow_fractional_native: bool = False
) -> bool:
    rate = _frame_rate(timeline)
    return rate in _SUPPORTED_INTEGER_RATES or (
        allow_fractional_native is True and rate == _QUALIFIED_FRACTIONAL_RATE
    )


def _canonical_json(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _stamp(event: Mapping[str, Any]) -> str:
    original = event["v2Event"]
    digest = _digest(_canonical_json(original).encode("utf-8"))
    return _canonical_json({"v2EventId": event["id"], "v2EventSha256": digest})


def _marker_stamp(marker: Mapping[str, Any]) -> str:
    event = marker["provenance"]
    stamp = {
        "v2EventId": marker["id"],
        "v2EventSha256": _digest(_canonical_json(event).encode("utf-8")),
    }
    # Only a production note says what it is, so an update can find it by itself.
    return _canonical_json(
        {**stamp, STAMP_KEY: True} if is_note_event(event) else stamp
    )


def _current_readback_target(
    resolve: Any,
    *,
    project_name: str,
    timeline_name: str,
    project_uid: str | None,
    timeline_uid: str | None,
) -> tuple[Any, Any, str, str]:
    manager = resolve.GetProjectManager()
    project = manager.GetCurrentProject() if manager is not None else None
    if project is None or project.GetName() != project_name:
        raise WorkflowV2Error("current Resolve project is not the build target")
    actual_project_uid = project.GetUniqueId()
    if (
        not isinstance(actual_project_uid, str)
        or not actual_project_uid.strip()
        or (project_uid is not None and actual_project_uid != project_uid)
    ):
        raise WorkflowV2Error("current Resolve project UID differs or is unavailable")
    timeline = project.GetCurrentTimeline()
    if timeline is None or timeline.GetName() != timeline_name:
        raise WorkflowV2Error(
            f"current Resolve timeline is not the build target {timeline_name!r}"
        )
    actual_timeline_uid = timeline.GetUniqueId()
    if (
        not isinstance(actual_timeline_uid, str)
        or not actual_timeline_uid.strip()
        or (timeline_uid is not None and actual_timeline_uid != timeline_uid)
    ):
        raise WorkflowV2Error(
            f"current Resolve timeline UID differs or is unavailable. "
            f"The baseline belongs to the original timeline {timeline_name!r}"
        )

    return manager, timeline, actual_project_uid, actual_timeline_uid


def _assert_readback_target(manager: Any, project_uid: str, timeline_uid: str) -> None:
    # The active timeline can change while its handles are being read.
    project = manager.GetCurrentProject()
    timeline = project.GetCurrentTimeline() if project is not None else None
    if (
        project is None
        or project.GetUniqueId() != project_uid
        or timeline is None
        or timeline.GetUniqueId() != timeline_uid
    ):
        raise WorkflowV2Error("current Resolve target changed during readback")


def _read_track_items(timeline: Any, kind: str, index: int) -> Sequence[Any]:
    items = timeline.GetItemListInTrack(kind, index)
    if not isinstance(items, (list, tuple)):
        raise WorkflowV2Error(f"item inventory unavailable: {kind} {index}")
    return items


def _verify_exported_edge_wipes(
    resolve: Any,
    timeline: Any,
    plans: Sequence[Mapping[str, Any]],
    track_index: int,
    *,
    directory: Path | None = None,
) -> None:
    try:
        with TemporaryDirectory(dir=directory, prefix="edge-wipe-readback-") as tmp:
            path = Path(tmp).resolve(strict=True) / "observed.otio"
            if not timeline.Export(str(path), resolve.EXPORT_OTIO):
                raise WorkflowV2Error("Resolve could not export Edge Wipe for readback")
            document = _strict_object(
                _read_regular(path, "Edge Wipe export", max_bytes=128 * 1024 * 1024),
                "Edge Wipe export",
            )
            verify_edge_wipe_otio(document, plans, track_index)
    except (AttributeError, KeyError, OSError, TypeError) as error:
        raise WorkflowV2Error("Edge Wipe export could not be verified") from error


def observe_current_timeline_v2(
    resolve: Any,
    view: Mapping[str, Any],
    *,
    project_name: str,
    timeline_name: str,
    project_uid: str | None = None,
    timeline_uid: str | None = None,
    transition_plans: Sequence[Mapping[str, Any]] = (),
) -> dict[str, Any]:
    """Fresh read-only SDK inventory of the *already current* target.

    Never loads or selects a project/timeline. Match items by their complete
    VERA event stamp, not time order or media name (both can be ambiguous).
    This is a structural check; it is not the full build-time media verifier.
    """
    _refuse_pdf_pictures(view)
    manager, timeline, actual_project_uid, actual_timeline_uid = (
        _current_readback_target(
            resolve,
            project_name=project_name,
            timeline_name=timeline_name,
            project_uid=project_uid,
            timeline_uid=timeline_uid,
        )
    )

    expected_timeline = cast(Mapping[str, Any], view["timeline"])
    start = expected_timeline["startFrame"]
    if (
        timeline.GetStartFrame() != start
        or timeline.GetEndFrame() != start + expected_timeline["durationFrames"]
    ):
        raise WorkflowV2Error("current timeline bounds differ from delivery view")
    background = graphic_background_native.observed_plan(view, timeline)
    tracks = (
        _native_otio_transport_tracks(view)
        if background is not None
        or _requires_native_otio(view)
        or any(
            is_edge_wipe(plan) and plan["disposition"] == "apply"
            for plan in transition_plans
        )
        else cast(list[dict[str, Any]], view["tracks"])
    )
    by_slot = {(track["kind"], track["index"]): track for track in tracks}
    actual_counts: dict[str, int] = {}
    for kind in ("video", "audio", "subtitle"):
        expected_count = max(
            (track["index"] for track in tracks if track["kind"] == kind),
            default=0,
        )
        count = timeline.GetTrackCount(kind)
        if type(count) is not int or count != expected_count:
            raise WorkflowV2Error(f"{kind} track count differs from delivery view")
        actual_counts[kind] = count
    for track in tracks:
        if timeline.GetTrackName(track["kind"], track["index"]) != track["name"]:
            raise WorkflowV2Error(f"track name differs: {track['id']}")

    copies = (
        graphic_background_native.verify(background, view, timeline)
        if background is not None
        else set()
    )
    events = cast(list[Mapping[str, Any]], view["events"])
    expected_events = {event["id"]: event for event in events}
    if len(expected_events) != len(events):
        raise WorkflowV2Error("duplicate expected event ID")
    observed: list[dict[str, Any]] = []
    seen_events: set[str] = set()
    seen_uids: set[str] = set()
    applicable_transitions = [
        plan for plan in transition_plans if plan["disposition"] == "apply"
    ]
    live_transitions: list[tuple[int, Any]] = []
    for kind, count in actual_counts.items():
        for index in range(1, count + 1):
            for item in _read_track_items(timeline, kind, index):
                if copies and item.GetUniqueId() in copies:
                    continue
                if (
                    applicable_transitions
                    and kind == "video"
                    and item.GetType() == "transition"
                ):
                    live_transitions.append((index, item))
                    continue
                stamp = item.GetMarkerCustomData(0)
                try:
                    data = json.loads(stamp) if isinstance(stamp, str) else None
                except ValueError:
                    data = None
                if not isinstance(data, dict):
                    raise WorkflowV2Error(
                        f"extra or unstamped TimelineItem on {kind} {index}"
                    )
                event_id = data.get("v2EventId")
                if not isinstance(event_id, str) or event_id not in expected_events:
                    raise WorkflowV2Error(
                        f"extra or unknown stamped TimelineItem on {kind} {index}"
                    )
                event = expected_events[event_id]
                if stamp != _stamp(event):
                    raise WorkflowV2Error(f"VERA event stamp differs: {event_id}")
                if event_id in seen_events:
                    raise WorkflowV2Error(f"duplicate TimelineItem event: {event_id}")
                seen_events.add(event_id)
                slot_track = by_slot.get((kind, index))
                if slot_track is None or event["trackId"] != slot_track["id"]:
                    raise WorkflowV2Error(f"event track differs: {event_id}")
                record = event["recordRange"]
                item_start = item.GetStart(False)
                duration = item.GetDuration(False)
                if (
                    type(item_start) is not int
                    or type(duration) is not int
                    or item_start != record["startFrame"]
                    or duration != record["durationFrames"]
                ):
                    raise WorkflowV2Error(f"event record range differs: {event_id}")
                uid = item.GetUniqueId()
                if not isinstance(uid, str) or not uid.strip() or uid in seen_uids:
                    raise WorkflowV2Error(
                        f"event UID missing or duplicated: {event_id}"
                    )
                seen_uids.add(uid)
                observed.append(
                    {
                        "eventId": event_id,
                        "resolveItemId": uid,
                        "trackId": slot_track["id"],
                        "trackKind": kind,
                        "trackIndex": index,
                        "startFrame": item_start,
                        "durationFrames": duration,
                    }
                )
    if seen_events != set(expected_events):
        missing = sorted(set(expected_events) - seen_events)
        raise WorkflowV2Error(f"missing TimelineItem events: {', '.join(missing)}")

    # A native transition is its own unstamped TimelineItem, not a VERA row
    # clip. Verify each signed transition without permitting extra/missing effects
    # or downgrading a changed transition to a mapless structural match.
    if len(live_transitions) != len(applicable_transitions):
        raise WorkflowV2Error("native transition inventory differs from signed plan")
    used_transition_uids: set[str] = set()
    for plan in applicable_transitions:
        matched_tracks = [t for t in tracks if t["id"] == plan["trackId"]]
        boundary_track = matched_tracks[0] if len(matched_tracks) == 1 else None
        opening = "outgoingEventId" not in plan
        outgoing = expected_events.get(plan.get("outgoingEventId"))
        incoming = expected_events.get(plan["incomingEventId"])
        if (
            boundary_track is None
            or boundary_track["kind"] != "video"
            or incoming is None
            or incoming["trackId"] != boundary_track["id"]
            or incoming["recordRange"]["startFrame"] != plan["boundaryFrame"]
            or (
                not opening
                and (
                    outgoing is None
                    or outgoing["trackId"] != boundary_track["id"]
                    or outgoing["recordRange"]["startFrame"]
                    + outgoing["recordRange"]["durationFrames"]
                    != plan["boundaryFrame"]
                )
            )
        ):
            raise WorkflowV2Error("signed transition row boundary differs")
        matched = [
            item
            for index, item in live_transitions
            if index == boundary_track["index"]
            and item.GetStart() == plan["startFrame"]
            and item.GetEnd() == plan["endFrame"]
        ]
        if len(matched) != 1 or not observe_native_transition(matched[0], plan):
            raise WorkflowV2Error("native transition identity or geometry differs")
        if is_swish(plan) and not swish_blur_matches(matched[0]):
            raise WorkflowV2Error(
                "the Swish motion blur differs from the tested values"
            )
        uid = matched[0].GetUniqueId()
        if uid in seen_uids or uid in used_transition_uids:
            raise WorkflowV2Error("native transition UID is duplicated")
        used_transition_uids.add(uid)

    markers = cast(list[Mapping[str, Any]], view["markers"])
    expected_markers = {marker["frame"]: marker for marker in markers}
    actual_markers = timeline.GetMarkers()
    if (
        len(expected_markers) != len(markers)
        or not isinstance(actual_markers, Mapping)
        or set(actual_markers) != set(expected_markers)
    ):
        raise WorkflowV2Error("timeline marker inventory differs")
    for frame, marker in expected_markers.items():
        actual = actual_markers[frame]
        if (
            not isinstance(actual, Mapping)
            or any(
                actual.get(key) != value
                for key, value in {
                    "color": _MARKER_COLORS[marker["color"]],
                    "name": marker["name"],
                    "note": marker["note"],
                    "duration": 1,
                }.items()
            )
            or timeline.GetMarkerCustomData(frame) != _marker_stamp(marker)
        ):
            raise WorkflowV2Error(f"timeline marker differs at frame {frame}")

    _assert_readback_target(manager, actual_project_uid, actual_timeline_uid)
    wipes = [plan for plan in applicable_transitions if is_edge_wipe(plan)]
    if wipes:
        track_index = next(t["index"] for t in tracks if t["id"] == wipes[0]["trackId"])
        _verify_exported_edge_wipes(resolve, timeline, wipes, track_index)
        _assert_readback_target(manager, actual_project_uid, actual_timeline_uid)
    return {
        "projectName": project_name,
        "resolveProjectId": actual_project_uid,
        "timelineName": timeline_name,
        "timelineId": actual_timeline_uid,
        "observed": observed,
    }


def _native_otio_scaling(framing: object) -> int:
    """Independent Studio OTIO Type-22 scale readback, NOT SDK SCALE_*.

    Studio 21.1.1.10's imported OTIO Type-22 scaling `2` means fit and `3`
    means fill. The `resolve.SCALE_FIT` and `.SCALE_CROP` constants are an
    unrelated SDK enum (on this installation they read 2.0 and 1.0). The
    successful one-shot import was previously rejected by comparing the two
    distinct enums. No other API-based placement route uses this mapping.
    """
    if framing == "contain":
        return 2
    if framing == "cover":
        return 3
    raise WorkflowV2Error("native OTIO framing policy has no measured scale value")


def _native_otio_single_frame_hold(
    event: Mapping[str, Any],
    source: Mapping[str, Any],
    manifest_source: Mapping[str, Any],
) -> bool:
    """Identify a frozen one-PNG-source native hold, not an ordinary video trim.

    Studio reports source frames 0..0 for a one-frame PNG held for 24+ timeline
    frames. Only the attested, motion-bearing still lane with a validated
    one-frame media mapping can use that source clock. The authored *record*
    duration is checked separately and never shortened or substituted.
    """
    picture = event.get("pictureTreatment")
    frame_map = manifest_source.get("sourceFrameMap")
    source_range = event.get("sourceRange")
    return (
        source.get("kind") == "still"
        and (
            event.get("kind") in {"quote_box", "lower_third", "table", "still_credit"}
            or (
                isinstance(picture, Mapping)
                and isinstance(picture.get("imageMotion"), Mapping)
                and isinstance(frame_map, Mapping)
                and type(frame_map.get("decodedPackageFrameCount")) is int
                and frame_map["decodedPackageFrameCount"] == 1
            )
        )
        and isinstance(source_range, Mapping)
        and source_range.get("startFrame") == 0
    )


_SOURCE_GETTERS = (
    "GetSourceStartFrame",
    "GetSourceEndFrame",
    "GetSourceStartTime",
    "GetSourceEndTime",
    "GetLeftOffset",
    "GetRightOffset",
    "GetSpeed",
)


def native_source_readings(item: Any) -> str:
    """Every source number Resolve reports for one clip. Read only."""

    def reading(owner: Any, name: str, *arguments: str) -> str:
        try:
            return repr(getattr(owner, name)(*arguments))
        except Exception as error:  # A report must not hide the first failure.
            return type(error).__name__

    parts = [f"{name[3:]}={reading(item, name)}" for name in _SOURCE_GETTERS]
    try:
        media = item.GetMediaPoolItem()
    except Exception:
        media = None
    parts += [
        f"{key}={reading(media, 'GetClipProperty', key)}" for key in ("Frames", "FPS")
    ]
    return ", ".join(parts)


class PublicResolveAdapter(AcceptedDeliveryAdapter):
    """The accepted #109 target guard with v2-only placement and readback."""

    _require_existing_timeline = False
    _v2_transition_plans: tuple[Mapping[str, Any], ...] = ()
    _v2_view_events: tuple[Mapping[str, Any], ...] = ()
    _bubble: BubbleShot | None = None
    _bubble_media_id: str | None = None
    # The Intro's own timeline, and the same timeline as a clip.
    _bubble_timeline_ids: tuple[str, str] | None = None

    def __init__(self, resolve: Any) -> None:
        super().__init__(resolve)
        self._v2_root: Path = Path(".")
        self._v2_timeline: Mapping[str, Any] = {}
        self._v2_tracks: tuple[dict[str, Any], ...] = ()
        self._v2_sources: dict[str, Mapping[str, Any]] = {}
        self._v2_manifest_sources: dict[str, Mapping[str, Any]] = {}
        self._v2_preparation_bindings: dict[str, Mapping[str, Any]] = {}
        self.expected_events: dict[str, Mapping[str, Any]] = {}
        self.expected_stamps: dict[str, str] = {}
        self.expected_properties: dict[str, dict[str, Any]] = {}
        self.expected_quote_boxes: dict[str, quote_box_native.QuoteBoxBinding] = {}
        self.quote_templates: dict[
            tuple[str | None, str], quote_box_native.InstalledQuoteTemplate
        ] = {}
        self.lower_third_setting_path: Path | None = None
        self.table_setting_path: Path | None = None
        self.lower_third_badge_hashes: Mapping[str, str] = {}
        self.lower_third_badges: Mapping[str, BadgeBuildCopy] = {}
        self.expected_fades: dict[str, dict[str, int]] = {}
        self.expected_source_ranges: dict[str, tuple[int, int]] = {}
        self.timeline_marker_stamps: dict[int, str] = {}
        self.expected_markers: dict[int, dict[str, Any]] = {}
        self._native_otio_imported = False
        self._capture_row_map = False
        self._reopened_row_items: list[dict[str, Any]] = []
        self._v2_transition_uids: dict[str, str] = {}
        self.source_range_details: list[str] = []
        self._bar_removal_runtime_enabled = False
        self._exclusive_narration_end = False

    def _locate_v2_boundary(self, plan: Mapping[str, Any]) -> dict[str, Any]:
        """Locate by exact timeline stamp and record geometry, never clip name."""
        self.assert_current_target()
        track = next(
            (record for record in self._v2_tracks if record["id"] == plan["trackId"]),
            None,
        )
        if track is None or track["kind"] != "video":
            raise WorkflowV2Error("transition track identity changed")
        items = self.timeline.GetItemListInTrack("video", track["index"])
        if not isinstance(items, (list, tuple)):
            raise WorkflowV2Error("live native boundary inventory is unknown")
        edges: dict[str, Any] = {}
        transitions: list[Any] = []
        event_ids = {"incoming": plan["incomingEventId"]}
        if "outgoingEventId" in plan:
            event_ids["outgoing"] = plan["outgoingEventId"]
        for item in items:
            if item.GetType() == "transition":
                if item.GetStart() <= plan["boundaryFrame"] <= item.GetEnd():
                    transitions.append(item)
                continue
            for side, event_id in event_ids.items():
                if item.GetMarkerCustomData(0) == self.expected_stamps.get(event_id):
                    if side in edges:
                        raise WorkflowV2Error("native boundary marker is duplicated")
                    event = self.expected_events.get(event_id)
                    if (
                        event is None
                        or event.get("id") != event_id
                        or event.get("trackId") != plan["trackId"]
                    ):
                        raise WorkflowV2Error(
                            "native boundary marker did not identify its signed event"
                        )
                    range_value = event["recordRange"]
                    if (
                        item.GetStart(False) != range_value["startFrame"]
                        or item.GetDuration(False) != range_value["durationFrames"]
                        or item.GetMediaPoolItem().GetMediaId()
                        != self.media_id_by_source.get(event["sourceId"])
                    ):
                        raise WorkflowV2Error(
                            "native boundary event range or media changed"
                        )
                    edges[side] = item
        if edges.keys() != event_ids.keys() or len(transitions) > 1:
            raise WorkflowV2Error(
                "native boundary clip/transition inventory is ambiguous"
            )
        return {
            **edges,
            "outgoingId": plan.get("outgoingEventId"),
            "incomingId": plan["incomingEventId"],
            "transition": transitions[0] if transitions else None,
            "stills": tuple(
                side
                for side, event_id in event_ids.items()
                if is_swish(plan)
                and self._v2_sources[self.expected_events[event_id]["sourceId"]]["kind"]
                == "still"
            ),
        }

    def apply_v2_transition(self, plan: Mapping[str, Any]) -> None:
        self.assert_current_target()
        ident = cast(str, plan["id"])
        if ident in self._v2_transition_uids:
            raise WorkflowV2Error("a native transition was already applied; no retry")
        self._v2_transition_uids[ident] = apply_guarded_transition(
            plan, self._locate_v2_boundary
        )

    def _note_source_range(
        self,
        event: Mapping[str, Any],
        item: Any,
        handles: Mapping[str, tuple[int, int]],
    ) -> None:
        """Say which clip differed and what Resolve reported. Numbers only (#2557)."""
        record = event["recordRange"]
        pre, post = handles.get(cast(str, event["id"]), (0, 0))
        self.source_range_details.append(
            f"{event['kind']} at frame {record['startFrame']} for "
            f"{record['durationFrames']}, transition frames {pre}/{post}: "
            + native_source_readings(item)
        )

    def _verify_v2_transitions(self, discrepancies: list[str]) -> None:
        """Post-reopen readback includes native effects without counting as clips."""
        if not self._v2_transition_plans:
            return
        expected = {
            p["id"]: p for p in self._v2_transition_plans if p["disposition"] == "apply"
        }
        observed: dict[str, Any] = {}
        all_transitions: list[Any] = []
        for track in self._v2_tracks:
            if track["kind"] != "video":
                continue
            for item in self.timeline.GetItemListInTrack("video", track["index"]):
                if item.GetType() == "transition":
                    all_transitions.append(item)
        if len(all_transitions) != len(expected):
            discrepancies.append("transition-inventory")
        for ident, plan in expected.items():
            try:
                located = self._locate_v2_boundary(plan)
                item = located["transition"]
                if not observe_native_transition(item, plan):
                    discrepancies.append("transition-geometry")
                elif item.GetUniqueId() != self._v2_transition_uids.get(ident):
                    discrepancies.append("transition-uid")
                elif is_swish(plan) and not swish_blur_matches(item):
                    discrepancies.append("swish-motion-blur")
                elif item.GetUniqueId() in observed:
                    discrepancies.append("transition-duplicate")
                else:
                    observed[item.GetUniqueId()] = item
            except (AttributeError, KeyError, TypeError, ValueError):
                discrepancies.append("transition-readback")
        if any(item.GetUniqueId() not in observed for item in all_transitions):
            discrepancies.append("transition-extra")
        wipes = [plan for plan in expected.values() if is_edge_wipe(plan)]
        if wipes:
            try:
                self._read_edge_wipe_angles(wipes)
            except (AttributeError, KeyError, OSError, TypeError, ValueError):
                discrepancies.append("edge-wipe-angle")
            self._verify_edge_wipe_audio(discrepancies)

    def _check_24fps_source_audio(
        self,
        event: Mapping[str, Any],
        item: Any,
        *,
        check_gain: bool,
    ) -> None:
        """Read the exact mono sidecar, not a clip with embedded or linked sound."""
        track = next(t for t in self._v2_tracks if t["id"] == event["trackId"])
        source = event["sourceRange"]
        record = event["recordRange"]
        start = source["startFrame"]
        exclusive = start + source["durationFrames"]
        expected_mapping = {
            "embedded_audio_channels": 1,
            "linked_audio": {},
            "track_mapping": {"1": {"channel_idx": [1], "mute": False, "type": "mono"}},
        }
        try:
            if (
                track["kind"] != "audio"
                or self.timeline.GetTrackSubType("audio", track["index"]) != "stereo"
                or not self.timeline.GetIsTrackEnabled("audio", track["index"])
                or item.GetType() == "transition"
                or item.GetStart(False) != record["startFrame"]
                or item.GetDuration(False) != record["durationFrames"]
                or item.GetMediaPoolItem().GetMediaId()
                != self.media_id_by_source[event["sourceId"]]
                or item.GetSourceStartFrame() != start
                or item.GetSourceEndFrame() != exclusive - 1
                or not _audio_time_is_nearest_sample(
                    item, "GetSourceStartTime", Fraction(start, 24)
                )
                or not _audio_time_is_nearest_sample(
                    item, "GetSourceEndTime", Fraction(exclusive, 24)
                )
                or not _audio_speed_matches(item)
                or json.loads(item.GetSourceAudioChannelMapping()) != expected_mapping
                or item.GetFades() != {"FadeIn": 0, "FadeOut": 0}
            ):
                raise WorkflowV2Error(
                    "24 fps source audio trim, routing or fades differ"
                )
            if check_gain:
                props = item.GetProperties()
                if (
                    not isinstance(props, Mapping)
                    or not _property_equal(props.get("AudioVolumeEnabled"), True)
                    or not _property_equal(props.get("AudioVolume"), event["gainDb"])
                ):
                    raise WorkflowV2Error("24 fps source audio gain differs")
        except WorkflowV2Error:
            raise
        except (AttributeError, KeyError, TypeError, ValueError) as error:
            raise WorkflowV2Error("24 fps source audio readback differs") from error

    def _verify_edge_wipe_audio(self, discrepancies: list[str]) -> None:
        expected = {
            "embedded_audio_channels": 1,
            "linked_audio": {},
            "track_mapping": {"1": {"channel_idx": [1], "mute": False, "type": "mono"}},
        }
        try:
            for index in range(1, self.timeline.GetTrackCount("audio") + 1):
                if (
                    self.timeline.GetTrackSubType("audio", index) != "stereo"
                    or not self.timeline.GetIsTrackEnabled("audio", index)
                    or any(
                        json.loads(item.GetSourceAudioChannelMapping()) != expected
                        for item in self.timeline.GetItemListInTrack("audio", index)
                    )
                ):
                    discrepancies.append("edge-wipe-audio-routing")
                    return
        except (AttributeError, TypeError, ValueError):
            discrepancies.append("edge-wipe-audio-routing")

    def _read_edge_wipe_angles(self, plans: Sequence[Mapping[str, Any]]) -> None:
        self.assert_current_target()
        track = next(t for t in self._v2_tracks if t["id"] == plans[0]["trackId"])
        _verify_exported_edge_wipes(
            self.resolve,
            self.timeline,
            plans,
            track["index"],
            directory=self._v2_root.parent,
        )
        self.assert_current_target()

    def import_verified_otio(
        self, otio_path: Path, view: Mapping[str, Any], timeline_name: str
    ) -> None:
        """Import exactly one attested timeline; never Append or retry on failure.

        The import itself is a potentially uncertain native write. All source,
        track, event and gap checks are performed before the first marker edit.
        A partial import is retained rather than repaired in-place.
        """
        _require_native_tables(view["events"])
        self.assert_current_target()
        if (
            self.expected_timeline_id is not None
            or self.expected_events
            or self.project.GetTimelineCount() != 0
        ):
            raise WorkflowV2Error("native OTIO requires one fresh empty target")
        imported = self.pool.ImportTimelineFromFile(
            str(otio_path), {"timelineName": timeline_name, "importSourceClips": True}
        )
        if imported is None or imported is False:
            raise WorkflowV2Error(
                "native OTIO import returned no timeline; never retry"
            )
        if (
            self.project.GetTimelineCount() != 1
            or imported.GetName() != timeline_name
            or not self.project.SetCurrentTimeline(imported)
        ):
            raise WorkflowV2Error("native OTIO created an unexpected timeline target")
        self.timeline = imported
        self.expected_timeline_name = timeline_name
        timeline_id = imported.GetUniqueId()
        if not isinstance(timeline_id, str) or not timeline_id:
            raise WorkflowV2Error("native OTIO timeline lacks a unique identity")
        self.expected_timeline_id = timeline_id
        self.assert_current_target()
        self._native_otio_imported = True
        self._bind_imported_media(view)
        self._check_imported_items(view)
        for event in view["events"]:
            if event["kind"] == "source_audio":
                track = next(t for t in view["tracks"] if t["id"] == event["trackId"])
                items = self.timeline.GetItemListInTrack(track["kind"], track["index"])
                item = next(
                    i
                    for i in items
                    if i.GetStart(False) == event["recordRange"]["startFrame"]
                )
                self._check_24fps_source_audio(event, item, check_gain=False)
                properties = {
                    "AudioVolumeEnabled": True,
                    "AudioVolume": event["gainDb"],
                }
                self.assert_current_target()
                if item.SetProperties(properties) is not True:
                    raise WorkflowV2Error("Resolve refused imported source audio gain")
                self._check_24fps_source_audio(event, item, check_gain=True)
                self.expected_properties[event["id"]] = properties
            elif event["kind"] in _SOUND_KINDS:
                self._configure_native_music(event)
            elif event["kind"] in {"quote_box", "lower_third", "table"}:
                track = next(
                    track for track in view["tracks"] if track["id"] == event["trackId"]
                )
                items = self.timeline.GetItemListInTrack(track["kind"], track["index"])
                matches = [
                    item
                    for item in items
                    if item.GetStart(False) == event["recordRange"]["startFrame"]
                    and item.GetDuration(False)
                    == event["recordRange"]["durationFrames"]
                    and item.GetMediaPoolItem() is not None
                    and item.GetMediaPoolItem().GetMediaId()
                    == self.media_id_by_source.get(event["sourceId"])
                ]
                if len(matches) != 1:
                    raise WorkflowV2Error(
                        "native OTIO Fusion title has no unique source-bound V4 item"
                    )
                if event["kind"] == "quote_box":
                    self._configure_quote_box(event, matches[0])
                elif event["kind"] == "lower_third":
                    self._read_or_configure_lower_third(
                        event, matches[0], configure=True
                    )
                else:
                    self._read_or_configure_table(event, matches[0], configure=True)

        # Native OTIO can import raw timeline markers, but not VERA's custom
        # readback stamp. Replace *only* the expected marker positions on this
        # newly created target; unexpected imported markers are a refusal.
        marker_frames = {marker["frame"] for marker in view["markers"]}
        imported_markers = self.timeline.GetMarkers()
        if (
            not isinstance(imported_markers, Mapping)
            or not set(imported_markers) <= marker_frames
        ):
            raise WorkflowV2Error("native OTIO imported unexpected script markers")
        for frame in sorted(imported_markers):
            self.assert_current_target()
            if not self.timeline.DeleteMarkerAtFrame(frame):
                raise WorkflowV2Error("native OTIO marker cannot be safely restamped")
        for event in cast(list[Mapping[str, Any]], view["events"]):
            self.assert_current_target()
            track = next(t for t in view["tracks"] if t["id"] == event["trackId"])
            items = self.timeline.GetItemListInTrack(track["kind"], track["index"])
            item = next(
                value
                for value in items
                if (not self._v2_transition_plans or value.GetType() != "transition")
                and value.GetStart(False) == event["recordRange"]["startFrame"]
            )
            stamp = _stamp(event)
            if not item.AddMarker(0, "Cyan", "VERA v2 event", event["id"], 1, stamp):
                raise WorkflowV2Error("native OTIO event stamp failed")
            event_id = cast(str, event["id"])
            self.expected_events[event_id] = event
            self.expected_stamps[event_id] = stamp
            picture = event.get("pictureTreatment")
            motion = (
                picture.get("imageMotion") if isinstance(picture, Mapping) else None
            )
            if isinstance(motion, Mapping):
                framing = cast(Mapping[str, Any], picture).get("framingPolicy")
                self.expected_properties[event_id] = {
                    "DynamicZoomEnabled": motion.get("mode") == "native_dynamic_zoom",
                    "Scaling": _native_otio_scaling(framing),
                }
            elif event["kind"] == "source_audio":
                if event_id not in self.expected_properties:
                    raise WorkflowV2Error("native source audio was not configured")
            elif event["kind"] in _SOUND_KINDS:
                # _configure_native_music wrote and read back these exact
                # values on the independently checked A5-A8 item above.
                if event_id not in self.expected_properties:
                    raise WorkflowV2Error("native music was not configured")
            else:
                self.expected_properties[event_id] = {}
            source_range = cast(Mapping[str, int], event["sourceRange"])
            self.expected_source_ranges[event_id] = (
                source_range["startFrame"],
                source_range["startFrame"] + source_range["durationFrames"] - 1,
            )

        edge_wipes = [
            plan
            for plan in self._v2_transition_plans
            if is_edge_wipe(plan) and plan["disposition"] == "apply"
        ]
        if edge_wipes:
            for plan in edge_wipes:
                item = self._locate_v2_boundary(plan)["transition"]
                if not observe_native_transition(item, plan):
                    raise WorkflowV2Error(
                        "imported Edge Wipe identity or geometry differs"
                    )
                self._v2_transition_uids[plan["id"]] = item.GetUniqueId()

    def _read_or_configure_lower_third(
        self, event: Mapping[str, Any], item: Any, *, configure: bool
    ) -> None:
        original = event.get("v2Event")
        snapshot = original.get("lowerThird") if isinstance(original, Mapping) else None
        setting = self.lower_third_setting_path
        if not isinstance(snapshot, Mapping) or setting is None:
            raise WorkflowV2Error(
                "EV24 Lower Third is missing its verified setting or values"
            )
        try:
            asset_id = snapshot["values"]["badgeOverrideAssetId"]
            digest = self.lower_third_badge_hashes.get(asset_id)
            native = (
                lower_third_native.configure_lower_third
                if configure
                else lower_third_native.verify_lower_third
            )
            native(
                item,
                setting,
                snapshot,
                badge=self.lower_third_badges.get(asset_id),
                badge_pin=(asset_id, digest) if digest is not None else None,
            )
        except lower_third_native.StudioGraphicError as error:
            raise WorkflowV2Error(str(error)) from error

    def _read_or_configure_table(
        self, event: Mapping[str, Any], item: Any, *, configure: bool
    ) -> None:
        original = event.get("v2Event")
        snapshot = original.get("table") if isinstance(original, Mapping) else None
        if not isinstance(snapshot, Mapping):
            raise WorkflowV2Error("EV24 Table is missing its verified values")
        try:
            if configure:
                setting = self.table_setting_path
                if setting is None:
                    raise WorkflowV2Error("EV24 Table is missing its verified setting")
                table_native.configure_table(item, setting, snapshot)
            else:
                table_native.verify_table(item, snapshot)
        except table_native.TableNativeError as error:
            raise WorkflowV2Error(str(error)) from error

    def _configure_quote_box(self, event: Mapping[str, Any], item: Any) -> None:
        if event.get("kind") != "quote_box":
            raise WorkflowV2Error("quote-box configuration received a non-quote event")
        original = event.get("v2Event")
        quote_box = original.get("quoteBox") if isinstance(original, Mapping) else None
        if not isinstance(quote_box, Mapping):
            raise WorkflowV2Error("quote box has no frozen per-use values")
        project_revision = quote_box.get("templateProjectRevisionId")
        revision = quote_box.get("templateRevision")
        if not isinstance(revision, str) or (
            project_revision is not None and not isinstance(project_revision, str)
        ):
            raise WorkflowV2Error("quote box has an invalid frozen template pin")
        key = (project_revision, revision)
        template = self.quote_templates.get(key)
        if template is None:
            raise WorkflowV2Error("quote box has no admitted exact template")
        self.assert_current_target()
        try:
            binding = quote_box_native.configure_quote_box(
                item,
                template.setting,
                quote_box,
                timeline_height=self._v2_timeline["height"],
                profile=template.profile,
            )
        except quote_box_native.QuoteBoxNativeError as error:
            raise WorkflowV2Error(str(error)) from error
        self.expected_quote_boxes[cast(str, event["id"])] = binding

    def _bind_imported_media(self, view: Mapping[str, Any]) -> None:
        sources = cast(list[Mapping[str, Any]], view["sources"])
        expected = {
            _package_path(self._v2_root, source["path"], "native OTIO source"): source[
                "id"
            ]
            for source in sources
        }
        if len(expected) != len(sources):
            raise WorkflowV2Error("native OTIO reuses an ambiguous media path")
        discovered: dict[Path, Any] = {}
        timeline_media = self.timeline.GetMediaPoolItem()
        timeline_media_id = timeline_media.GetMediaId() if timeline_media else None
        pending = [self.pool.GetRootFolder()]
        seen_folders: set[str] = set()
        while pending:
            folder = pending.pop()
            folder_id = folder.GetUniqueId()
            if not isinstance(folder_id, str) or folder_id in seen_folders:
                raise WorkflowV2Error("native OTIO has a cyclic or duplicate media bin")
            seen_folders.add(folder_id)
            for item in folder.GetClipList():
                if item.GetMediaId() == timeline_media_id:
                    continue
                path = item.GetClipProperty("File Path")
                if not isinstance(path, str) or not path:
                    raise WorkflowV2Error(
                        "native OTIO imported a media item without a file"
                    )
                absolute = Path(path).resolve()
                if absolute in discovered or absolute not in expected:
                    raise WorkflowV2Error(
                        "native OTIO duplicated or substituted package media"
                    )
                discovered[absolute] = item
            pending.extend(folder.GetSubFolderList())
        if set(discovered) != set(expected):
            raise WorkflowV2Error("native OTIO media inventory is incomplete")
        self.media_by_source = {
            source_id: discovered[path] for path, source_id in expected.items()
        }
        self.media_id_by_source = {}
        for source_id, item in self.media_by_source.items():
            media_id = item.GetMediaId()
            if not isinstance(media_id, str) or not media_id:
                raise WorkflowV2Error(
                    "native OTIO imported source lacks media identity"
                )
            self.media_id_by_source[source_id] = media_id
        if len(set(self.media_id_by_source.values())) != len(sources):
            raise WorkflowV2Error("native OTIO media identities collide")

    def _check_imported_items(self, view: Mapping[str, Any]) -> None:
        tracks = _native_otio_transport_tracks(view)
        if self.timeline.GetStartFrame() != view["timeline"]["startFrame"] or (
            self.timeline.GetEndFrame()
            != view["timeline"]["startFrame"] + view["timeline"]["durationFrames"]
        ):
            raise WorkflowV2Error("native OTIO changed the authored timeline duration")
        for kind in ("video", "audio", "subtitle"):
            if self.timeline.GetTrackCount(kind) != max(
                (t["index"] for t in tracks if t["kind"] == kind), default=0
            ):
                raise WorkflowV2Error("native OTIO created duplicate or missing tracks")
        for track in tracks:
            kind, index = track["kind"], track["index"]
            if self.timeline.GetTrackName(kind, index) != track["name"]:
                raise WorkflowV2Error("native OTIO changed the source track name")
            wanted = sorted(
                (e for e in view["events"] if e["trackId"] == track["id"]),
                key=lambda e: e["recordRange"]["startFrame"],
            )
            actual = sorted(
                (
                    item
                    for item in self.timeline.GetItemListInTrack(kind, index)
                    if not self._v2_transition_plans or item.GetType() != "transition"
                ),
                key=lambda item: item.GetStart(False),
            )
            if len(actual) != len(wanted):
                raise WorkflowV2Error("native OTIO duplicated or dropped an event")
            for event, item in zip(wanted, actual, strict=True):
                record = event["recordRange"]
                media = item.GetMediaPoolItem()
                picture = event.get("pictureTreatment")
                motion = (
                    picture.get("imageMotion") if isinstance(picture, Mapping) else None
                )
                expected_zoom = (
                    motion.get("mode") == "native_dynamic_zoom"
                    if isinstance(motion, Mapping)
                    else None
                )
                if (
                    item.GetStart(False) != record["startFrame"]
                    or item.GetDuration(False) != record["durationFrames"]
                    or media is None
                    or media.GetMediaId()
                    != self.media_id_by_source.get(event["sourceId"])
                ):
                    raise WorkflowV2Error(
                        "native OTIO event order, duration or source differs"
                    )
                if expected_zoom is not None:
                    properties = item.GetProperties()
                    framing = cast(Mapping[str, Any], picture).get("framingPolicy")
                    scale = _native_otio_scaling(framing)
                    if (
                        not isinstance(properties, Mapping)
                        or not _property_equal(
                            properties.get("DynamicZoomEnabled"), expected_zoom
                        )
                        or not _property_equal(properties.get("Scaling"), scale)
                    ):
                        raise WorkflowV2Error(
                            "native OTIO lost qualified scaling/zoom on import"
                        )

    def _configure_native_music(self, event: Mapping[str, Any]) -> None:
        """Set exactly the signed A5-A8 occurrence; never infer it from a name."""
        self.assert_current_target()
        track = next(
            (track for track in self._v2_tracks if track["id"] == event["trackId"]),
            None,
        )
        source_id = cast(str, event["sourceId"])
        source = self._v2_sources.get(source_id)
        record, source_range = event["recordRange"], event["sourceRange"]
        treatment = event.get("musicTreatment")
        # The signed track's index, never its name, is the only lane this may touch.
        role = (
            "music"
            if event["kind"] == "music"
            else event.get("v2Event", {}).get("trackRole")
        )
        lane = 0 if track is None else cast(int, track["index"])
        if (
            event["kind"] not in _SOUND_KINDS
            or (event["kind"] == "row_audio" and role == "music")
            or role not in SOUND_LANES
            or track is None
            or track["kind"] != "audio"
            or lane not in SOUND_LANES.values()
            or source is None
            or source["kind"] != "audio"
            or not isinstance(treatment, Mapping)
            or event["gainDb"] != treatment.get("gainDb")
            or not isinstance(source_range, Mapping)
        ):
            raise WorkflowV2Error("native music lane binding is invalid")
        items = self.timeline.GetItemListInTrack("audio", lane)
        if not isinstance(items, (list, tuple)):
            raise WorkflowV2Error("native music track is unreadable")
        matching = [
            item
            for item in items
            if item.GetStart(False) == record["startFrame"]
            and item.GetDuration(False) == record["durationFrames"]
            and item.GetMediaPoolItem() is not None
            and item.GetMediaPoolItem().GetMediaId()
            == self.media_id_by_source.get(source_id)
        ]
        if len(matching) != 1:
            raise WorkflowV2Error(
                f"native music has no unique source-bound A{lane} item"
            )
        item = matching[0]
        if not _music_record_matches(item, record):
            raise WorkflowV2Error("native music sits between frames before writes")
        start = source_range["startFrame"]
        end = start + source_range["durationFrames"] - 1
        if _music_source_discrepancies(
            item,
            _frame_rate(self._v2_timeline),
            start,
            end,
            item.GetSourceStartFrame(),
            item.GetSourceEndFrame(),
        ):
            raise WorkflowV2Error("native music source trim differs before writes")
        properties = {"AudioVolumeEnabled": True, "AudioVolume": treatment["gainDb"]}
        fades = {
            "FadeIn": treatment["fadeInFrames"],
            "FadeOut": treatment["fadeOutFrames"],
        }
        self.assert_current_target()
        if item.SetProperties(properties) is not True:
            raise WorkflowV2Error(f"Resolve rejected signed music gain on A{lane}")
        self.assert_current_target()
        if item.SetFades(fades) is not True:
            raise WorkflowV2Error(f"Resolve rejected signed music fades on A{lane}")
        actual_properties = item.GetProperties()
        actual_fades = item.GetFades()
        if (
            not isinstance(actual_properties, Mapping)
            or not isinstance(actual_fades, Mapping)
            or any(
                not _property_equal(actual_properties.get(k), v)
                for k, v in properties.items()
            )
            or any(
                not _property_equal(actual_fades.get(k), v) for k, v in fades.items()
            )
        ):
            raise WorkflowV2Error("Resolve did not retain signed music gain/fades")
        event_id = cast(str, event["id"])
        self.expected_properties[event_id] = properties
        self.expected_fades[event_id] = fades

    def place_event(
        self,
        event: Mapping[str, Any],
        *,
        before_append: Callable[[], None] | None = None,
    ) -> None:
        _require_native_tables((event,))
        self.assert_current_target()
        source_id = cast(str, event["sourceId"])
        media = self.media_by_source.get(source_id)
        if media is None:
            raise WorkflowV2Error("delivery event source was not imported")
        source_range = event.get("sourceRange")
        record_range = cast(Mapping[str, int], event["recordRange"])
        bubble = self._bubble if self._is_bubble(event) else None
        if source_range is None:
            source_start, source_duration = 0, record_range["durationFrames"]
        elif bubble is not None:
            # The Intro's own timeline counts in the animation's frames.
            source_start = 0
            source_duration = bubble.source_frames(
                record_range["durationFrames"], self._timeline_fps()
            )
        else:
            source_start, source_duration = _frame_range(
                source_range, "delivery source range"
            )
        source_record = getattr(self, "_v2_sources", {}).get(source_id)
        source_kind = (
            cast(str, source_record["kind"])
            if isinstance(source_record, Mapping)
            else ""
        )
        still_media = source_kind == "still"
        compose_as_still = isinstance(
            source_record, Mapping
        ) and _uses_still_composition(event, source_kind)
        presenter_properties: dict[str, float] = {}
        picture = event.get("pictureTreatment")
        if isinstance(picture, Mapping) and picture.get("kind") == "still":
            composition = picture.get("composition")
            if isinstance(composition, Mapping) and "presenterCrop" in composition:
                reference = picture.get("reference")
                bar_removal = event.get("barRemoval")
                if not compose_as_still or not isinstance(reference, Mapping):
                    raise WorkflowV2Error("presenter crop needs a bound still")
                if (
                    isinstance(bar_removal, Mapping)
                    and bar_removal.get("decision") == "apply"
                ):
                    raise WorkflowV2Error(
                        "presenter crop cannot combine with bar removal"
                    )
                try:
                    # crop_transform validates every dimension at runtime.
                    presenter_properties = crop_transform(
                        composition["presenterCrop"],
                        cast(int, reference.get("width")),
                        cast(int, reference.get("height")),
                        cast(int, self._v2_timeline.get("width")),
                        cast(int, self._v2_timeline.get("height")),
                    )
                except (ValueError, TypeError) as error:
                    raise WorkflowV2Error("invalid presenter crop geometry") from error
        marked = False
        try:
            if still_media:
                source_duration = _still_source_frame_duration(
                    source_duration,
                    media.GetClipProperty("FPS"),
                    self._v2_timeline["frameRate"],
                )
                if not media.SetMarkInOut(
                    source_start, source_start + source_duration, "video"
                ):
                    raise WorkflowV2Error(
                        "still media refused its authored frame range"
                    )
                marked = True
            track = next(
                value for value in self._v2_tracks if value["id"] == event["trackId"]
            )
            media_type = 2 if event["trackKind"] == "audio" else 1
            infos = [
                {
                    "mediaPoolItem": media,
                    "startFrame": source_start,
                    "endFrame": source_start
                    + source_duration
                    + (self._still_end_frame_compensation() if still_media else 0),
                    "mediaType": media_type,
                    "trackIndex": track["index"],
                    "recordFrame": record_range["startFrame"],
                }
            ]
            if before_append is not None:
                before_append()
            placed = self.pool.AppendToTimeline(infos)
        finally:
            if marked and not media.ClearMarkInOut("video"):
                raise WorkflowV2Error("still media mark range could not be cleared")
        if not isinstance(placed, (list, tuple)) or len(placed) != 1:
            raise WorkflowV2Error("Resolve did not append exactly one v2 event")
        item = placed[0]
        custom_data = _stamp(event)
        if not item.AddMarker(
            0, "Cyan", "VERA v2 event", cast(str, event["id"]), 1, custom_data
        ):
            raise WorkflowV2Error("Resolve could not stamp the v2 event")
        if event["kind"] == "quote_box":
            self._configure_quote_box(event, item)
        elif event["kind"] == "lower_third":
            self._read_or_configure_lower_third(event, item, configure=True)
        elif event["kind"] == "table":
            self._read_or_configure_table(event, item, configure=True)
        elif event["kind"] in _SOUND_KINDS:
            self._configure_native_music(event)
        expected_properties: dict[str, Any] = self.expected_properties.get(
            cast(str, event["id"]), {}
        )
        bar_properties: dict[str, Any] = {}
        if event["kind"] == "source_audio":
            gain = cast(float, event["gainDb"])
            expected_properties = {"AudioVolumeEnabled": True, "AudioVolume": gain}
        elif compose_as_still:
            scale_fit = getattr(self.resolve, "SCALE_FIT", None)
            composite_normal = getattr(self.resolve, "COMPOSITE_NORMAL", None)
            if scale_fit is None or composite_normal is None:
                raise WorkflowV2Error(
                    "Resolve does not expose required still-composition constants"
                )
            expected_properties = {
                "Scaling": scale_fit,
                "CompositeEnabled": True,
                "CompositeMode": composite_normal,
                "TransformEnabled": True,
                "DynamicZoomEnabled": False,
                "Pan": 0.0,
                "Tilt": 0.0,
                "ZoomX": 1.0,
                "ZoomY": 1.0,
                "RotationAngle": 0.0,
                # Resolve expresses the neutral anchor as an offset from centre.
                "AnchorPointX": 0.0,
                "AnchorPointY": 0.0,
                "FlipX": False,
                "FlipY": False,
            }
            expected_properties.update(presenter_properties)
        bar_removal = event.get("barRemoval")
        if isinstance(bar_removal, Mapping) and bar_removal.get("decision") == "apply":
            if not getattr(self, "_bar_removal_runtime_enabled", False):
                raise WorkflowV2Error(
                    "bar-removal transform reached Resolve without native preflight"
                )
            zoom = bar_removal.get("zoom")
            if (
                isinstance(zoom, bool)
                or not isinstance(zoom, (int, float))
                or not math.isfinite(zoom)
                or zoom <= 1
                or zoom > 1.4
            ):
                raise WorkflowV2Error("bar-removal zoom is outside its attested bounds")
            bar_properties = {
                "ZoomX": zoom,
                "ZoomY": zoom,
                "Pan": 0.0,
                "Tilt": 0.0,
            }
            for property_name in ("ZoomX", "ZoomY"):
                self.assert_current_target()
                if item.SetProperty(property_name, zoom) is not True:
                    raise WorkflowV2Error(
                        f"Resolve rejected centered bar-removal {property_name}"
                    )
            actual_after_bar_set = item.GetProperties()
            if not isinstance(actual_after_bar_set, Mapping) or any(
                not _property_equal(actual_after_bar_set.get(key), value)
                for key, value in bar_properties.items()
            ):
                raise WorkflowV2Error(
                    "Resolve did not immediately retain centered bar-removal zoom"
                )
        expected_properties.update(bar_properties)
        if expected_properties:
            remaining_properties = {
                key: value
                for key, value in expected_properties.items()
                if key not in bar_properties
            }
            if "Scaling" in remaining_properties:
                self.assert_current_target()
                if not item.SetProperties({"Scaling": remaining_properties["Scaling"]}):
                    raise WorkflowV2Error("Resolve rejected v2 event scaling")
                remaining_properties = {
                    key: value
                    for key, value in remaining_properties.items()
                    if key != "Scaling"
                }
                if remaining_properties:
                    self.assert_current_target()
                    if not item.SetProperties(remaining_properties):
                        raise WorkflowV2Error("Resolve rejected v2 event properties")
            elif remaining_properties:
                self.assert_current_target()
                if not item.SetProperties(remaining_properties):
                    raise WorkflowV2Error("Resolve rejected v2 event properties")
            actual = item.GetProperties()
            if not isinstance(actual, Mapping) or any(
                not _property_equal(actual.get(key), value)
                for key, value in expected_properties.items()
            ):
                raise WorkflowV2Error("Resolve did not retain v2 event properties")
        if event["kind"] == "source_audio" and self._v2_timeline.get("frameRate") == {
            "numerator": 24,
            "denominator": 1,
        }:
            self._check_24fps_source_audio(event, item, check_gain=True)
        event_id = cast(str, event["id"])
        self.expected_events[event_id] = event
        self.expected_stamps[event_id] = custom_data
        self.expected_properties[event_id] = expected_properties
        self.expected_source_ranges[event_id] = (
            source_start,
            source_start + source_duration - 1,
        )

    def add_v2_marker(self, marker: Mapping[str, Any]) -> None:
        self.assert_current_target()
        custom = _marker_stamp(marker)
        if not self.timeline.AddMarker(
            marker["frame"],
            _MARKER_COLORS[marker["color"]],
            marker["name"],
            marker["note"],
            1,
            custom,
        ):
            raise WorkflowV2Error("Resolve could not add a script marker")
        frame = cast(int, marker["frame"])
        self.timeline_marker_stamps[frame] = custom
        self.expected_markers[frame] = {
            "color": _MARKER_COLORS[cast(str, marker["color"])],
            "name": marker["name"],
            "note": marker["note"],
            "duration": 1,
        }

    def configure_tracks(self, tracks: Sequence[Mapping[str, Any]]) -> None:
        self._v2_tracks = tuple(dict(track) for track in tracks)
        super().configure_tracks(tracks)

    def import_media(self, sources: Sequence[tuple[str, Path]]) -> None:
        """Import the package, with the Intro's animation at its own rate."""
        bubble = self._bubble
        super().import_media(
            sources
            if bubble is None
            else [
                (key, bubble.animation if key == bubble.source_id else path)
                for key, path in sources
            ]
        )

    def _timeline_fps(self) -> Fraction:
        return Fraction(*_frame_rate(self._v2_timeline))

    def _is_bubble(self, event: Mapping[str, Any]) -> bool:
        return self._bubble is not None and event.get("id") == self._bubble.event_id

    def _bubble_needs(self) -> int:
        """Animation frames under the first shot and the Swish that follows it."""
        assert self._bubble is not None
        event = next(
            event
            for event in self._v2_view_events
            if event["id"] == self._bubble.event_id
        )
        spare = max(
            (
                plan["endFrame"] - plan["boundaryFrame"]
                for plan in self._v2_transition_plans
                if plan["disposition"] == "apply"
                and plan.get("outgoingEventId") == self._bubble.event_id
            ),
            default=0,
        )
        return self._bubble.source_frames(
            event["recordRange"]["durationFrames"] + spare, self._timeline_fps()
        )

    def create_bubble(self) -> None:
        """Put the title over the animation, then use that timeline as the clip."""
        bubble = self._bubble
        assert bubble is not None
        self.assert_current_target()
        media = self.media_by_source[bubble.source_id]
        try:
            timeline = create_bubble_timeline(
                self.resolve,
                self.project,
                self.pool,
                media,
                bubble,
                self._bubble_needs(),
            )
        except IntroBubbleError as error:
            raise WorkflowV2Error(str(error)) from error
        clip = timeline.GetMediaPoolItem()
        clip_id = clip.GetMediaId() if clip is not None else None
        uid = timeline.GetUniqueId()
        if not isinstance(clip_id, str) or not clip_id or not isinstance(uid, str):
            raise WorkflowV2Error("the Intro's own timeline has no identity")
        self._bubble_media_id = media.GetMediaId()
        self._bubble_timeline_ids = (uid, clip_id)
        self.media_by_source[bubble.source_id] = clip
        self.media_id_by_source[bubble.source_id] = clip_id

    def _support_timelines(self) -> int:
        return 0 if self._bubble_timeline_ids is None else 1

    def _bubble_discrepancies(self, item: Any) -> list[str]:
        """Read the Intro's first shot back, inside and out."""
        bubble = self._bubble
        assert bubble is not None and self._bubble_timeline_ids is not None
        found = [
            timeline
            for timeline in (
                self.project.GetTimelineByIndex(index)
                for index in range(1, self.project.GetTimelineCount() + 1)
            )
            if timeline.GetUniqueId() == self._bubble_timeline_ids[0]
        ]
        if len(found) != 1 or self._bubble_media_id is None:
            return ["intro-timeline"]
        try:
            problem = bubble_problem(
                found[0], self._bubble_media_id, bubble, self._bubble_needs()
            )
        except IntroBubbleError:
            problem = "intro-title"
        end = bubble.source_frames(item.GetDuration(False), self._timeline_fps())
        if item.GetSourceStartFrame() != 0 or item.GetSourceEndFrame() not in (
            end - 1,
            end,
        ):
            return [*([problem] if problem else []), "event-source-range"]
        return [problem] if problem else []

    def verify(self, view: Mapping[str, Any]) -> tuple[str, ...]:
        discrepancies: list[str] = []
        self.source_range_details = []
        transition_source_handles: dict[str, tuple[int, int]] = {}
        for plan in self._v2_transition_plans:
            if plan["disposition"] != "apply" or "outgoingEventId" not in plan:
                continue
            outgoing, incoming = plan["outgoingEventId"], plan["incomingEventId"]
            transition_source_handles[outgoing] = (
                transition_source_handles.get(outgoing, (0, 0))[0],
                plan["endFrame"] - plan["boundaryFrame"],
            )
            transition_source_handles[incoming] = (
                plan["boundaryFrame"] - plan["startFrame"],
                transition_source_handles.get(incoming, (0, 0))[1],
            )
        # Keep the actual reopened TimelineItem handles in the *same* structural
        # readback that checks geometry, source, stamps and native properties.
        # An incomplete readback cannot become a row map.
        self._reopened_row_items = []
        seen_item_ids: set[str] = set()
        try:
            if self.project.GetName() != self.expected_project_name:
                discrepancies.append("project-name")
            if self.timeline.GetName() != self.expected_timeline_name:
                discrepancies.append("timeline-name")
            for key, expected_value in self.expected_settings.items():
                actual = str(self.project.GetSetting(key))
                if not _setting_matches(key, expected_value, actual):
                    discrepancies.append("project-settings")
                    break
            expected_rate = self.expected_settings.get("timelineFrameRate")
            if expected_rate in _REOPENED_RATE_CHECKED and not _setting_matches(
                "timelineFrameRate",
                expected_rate,
                str(self.timeline.GetSetting("timelineFrameRate")),
            ):
                discrepancies.append("timeline-frame-rate")
            timeline = cast(Mapping[str, Any], view["timeline"])
            if self.timeline.GetStartFrame() != timeline["startFrame"]:
                discrepancies.append("timeline-start")
            if (
                self.timeline.GetEndFrame()
                != timeline["startFrame"] + timeline["durationFrames"]
            ):
                discrepancies.append("timeline-end")
            background = getattr(self, "_v2_graphic_background", None)
            expected_tracks = (
                _native_otio_transport_tracks(view)
                if background is not None
                or getattr(self, "_native_otio_imported", False)
                or any(event["kind"] in _SOUND_KINDS for event in view["events"])
                else view["tracks"]
            )
            actual_track_counts: dict[str, int] = {}
            for kind in ("video", "audio", "subtitle"):
                expected_count = max(
                    (
                        track["index"]
                        for track in expected_tracks
                        if track["kind"] == kind
                    ),
                    default=0,
                )
                actual_count = self.timeline.GetTrackCount(kind)
                actual_track_counts[kind] = actual_count
                if actual_count != expected_count:
                    discrepancies.append("track-count")
            for track in expected_tracks:
                if (
                    self.timeline.GetTrackName(track["kind"], track["index"])
                    != track["name"]
                ):
                    discrepancies.append("track-name")
            by_track: dict[tuple[str, int], list[Mapping[str, Any]]] = {}
            for event in cast(list[Mapping[str, Any]], view["events"]):
                track = next(
                    value
                    for value in expected_tracks
                    if value["id"] == event["trackId"]
                )
                by_track.setdefault((track["kind"], track["index"]), []).append(event)
            copies = (
                graphic_background_native.verify(background, view, self.timeline)
                if background is not None
                else set()
            )
            for kind, track_count in actual_track_counts.items():
                for index in range(1, track_count + 1):
                    expected = by_track.get((kind, index), [])
                    actual_items = list(self.timeline.GetItemListInTrack(kind, index))
                    if copies:
                        actual_items = [
                            item
                            for item in actual_items
                            if item.GetUniqueId() not in copies
                        ]
                    if self._v2_transition_plans and kind == "video":
                        actual_items = [
                            item
                            for item in actual_items
                            if item.GetType() != "transition"
                        ]
                    expected_sorted = sorted(
                        expected, key=lambda item: item["recordRange"]["startFrame"]
                    )
                    actual_sorted = sorted(
                        actual_items, key=lambda item: item.GetStart(False)
                    )
                    if len(expected_sorted) != len(actual_sorted):
                        discrepancies.append("event-count")
                        continue
                    for event, item in zip(expected_sorted, actual_sorted, strict=True):
                        event_id = cast(str, event["id"])
                        record = event["recordRange"]
                        if (
                            item.GetStart(False) != record["startFrame"]
                            or item.GetDuration(False) != record["durationFrames"]
                            or (
                                event["kind"] in _SOUND_KINDS
                                and not _music_record_matches(item, record)
                            )
                        ):
                            discrepancies.append("event-record-range")
                        source_range = event.get("sourceRange")
                        source_record = self._v2_sources.get(
                            cast(str, event["sourceId"]), {}
                        )
                        manifest_source = getattr(self, "_v2_manifest_sources", {}).get(
                            cast(str, event["sourceId"]), {}
                        )
                        try:
                            source_clock_rate = _frame_rate(timeline)
                        except WorkflowV2Error:
                            source_clock_rate = None
                        is_24fps_source_clock = source_clock_rate == (24, 1)
                        bubble_item = self._is_bubble(event)
                        if bubble_item:
                            discrepancies.extend(self._bubble_discrepancies(item))
                        qualified_source_clock = not bubble_item and (
                            (
                                source_clock_rate == _QUALIFIED_FRACTIONAL_RATE
                                or is_24fps_source_clock
                            )
                            and isinstance(source_record, Mapping)
                            and (
                                source_record.get("kind") in {"video", "still"}
                                or (
                                    source_record.get("kind") == "audio"
                                    and event.get("kind") == "narration"
                                    and isinstance(event.get("v2Event"), Mapping)
                                )
                            )
                        )
                        legacy_24_source_range_matches = False
                        if (
                            qualified_source_clock
                            and is_24fps_source_clock
                            and source_range is not None
                        ):
                            legacy_24_source_range = self.expected_source_ranges.get(
                                event_id,
                                (
                                    source_range["startFrame"],
                                    source_range["startFrame"]
                                    + source_range["durationFrames"]
                                    - 1,
                                ),
                            )
                            if getattr(
                                self, "_native_otio_imported", False
                            ) and _native_otio_single_frame_hold(
                                event, source_record, manifest_source
                            ):
                                legacy_24_source_range = (0, 0)
                            legacy_24_source_range_matches = (
                                item.GetSourceStartFrame() == legacy_24_source_range[0]
                                and item.GetSourceEndFrame()
                                == legacy_24_source_range[1]
                            )
                        if qualified_source_clock and (
                            not is_24fps_source_clock
                            or not legacy_24_source_range_matches
                        ):
                            media_item = item.GetMediaPoolItem()
                            if media_item is None:
                                discrepancies.append("event-source-range")
                                self._note_source_range(
                                    event, item, transition_source_handles
                                )
                            else:
                                source_times = {
                                    method_name: getattr(item, method_name)()
                                    for method_name in (
                                        "GetSourceStartTime",
                                        "GetSourceEndTime",
                                    )
                                    if callable(getattr(item, method_name, None))
                                }
                                speed_method = getattr(item, "GetSpeed", None)
                                properties_method = getattr(
                                    media_item, "GetClipProperty", None
                                )
                                source_range_matches = (
                                    callable(speed_method)
                                    and callable(properties_method)
                                    and _fractional_source_range_matches(
                                        event=event,
                                        source=source_record,
                                        manifest_source=manifest_source,
                                        preparation_bindings=self._v2_preparation_bindings,
                                        timeline=timeline,
                                        allow_24fps=is_24fps_source_clock,
                                        transition_handles=transition_source_handles.get(
                                            event_id, (0, 0)
                                        ),
                                        actual_start=item.GetSourceStartFrame(),
                                        actual_end=item.GetSourceEndFrame(),
                                        source_times=source_times,
                                        speed=speed_method(),
                                        media_properties=properties_method(),
                                        record_duration=cast(
                                            int, record["durationFrames"]
                                        ),
                                        exclusive_narration_end=(
                                            self._exclusive_narration_end
                                        ),
                                    )
                                )
                                if not source_range_matches:
                                    discrepancies.append("event-source-range")
                                    self._note_source_range(
                                        event, item, transition_source_handles
                                    )
                        else:
                            if source_range is not None and not bubble_item:
                                expected_source_range = self.expected_source_ranges.get(
                                    event_id,
                                    (
                                        source_range["startFrame"],
                                        source_range["startFrame"]
                                        + source_range["durationFrames"]
                                        - 1,
                                    ),
                                )
                                manifest_source = getattr(
                                    self, "_v2_manifest_sources", {}
                                ).get(cast(str, event["sourceId"]), {})
                                if getattr(
                                    self, "_native_otio_imported", False
                                ) and _native_otio_single_frame_hold(
                                    event, source_record, manifest_source
                                ):
                                    # The verified PNG has ONE source frame,
                                    # even though its output hold spans the
                                    # independently checked record duration.
                                    expected_source_range = (0, 0)
                                    held_media = item.GetMediaPoolItem()
                                    count = (
                                        held_media.GetClipProperty("Frames")
                                        if held_media is not None
                                        else None
                                    )
                                    if count != "1" and not (
                                        type(count) is int and count == 1
                                    ):
                                        discrepancies.append("event-source-frames")
                                actual_start = item.GetSourceStartFrame()
                                actual_end = item.GetSourceEndFrame()
                                background_video_clock = (
                                    background is not None
                                    and source_clock_rate in {(30, 1), (30000, 1001)}
                                )
                                if (
                                    (
                                        source_clock_rate == (25, 1)
                                        or background_video_clock
                                    )
                                    and source_record.get("kind") == "video"
                                    and (actual_start, actual_end)
                                    != expected_source_range
                                ):
                                    # Studio's Local route may report the exclusive
                                    # end. Require its source clock and bound media.
                                    media_item = item.GetMediaPoolItem()
                                    source_times = {
                                        name: getattr(item, name)()
                                        for name in (
                                            "GetSourceStartTime",
                                            "GetSourceEndTime",
                                        )
                                        if callable(getattr(item, name, None))
                                    }
                                    speed_method = getattr(item, "GetSpeed", None)
                                    properties_method = getattr(
                                        media_item, "GetClipProperty", None
                                    )
                                    source_range_matches = (
                                        callable(speed_method)
                                        and callable(properties_method)
                                        and _fractional_source_range_matches(
                                            event=event,
                                            source=source_record,
                                            manifest_source=manifest_source,
                                            preparation_bindings=self._v2_preparation_bindings,
                                            timeline=timeline,
                                            actual_start=actual_start,
                                            actual_end=actual_end,
                                            source_times=source_times,
                                            speed=speed_method(),
                                            media_properties=properties_method(),
                                            record_duration=record["durationFrames"],
                                            allow_25fps_video=True,
                                            allow_background_video=background_video_clock,
                                        )
                                    )
                                    if not source_range_matches:
                                        discrepancies.append("event-source-range")
                                        self._note_source_range(
                                            event, item, transition_source_handles
                                        )
                                else:
                                    if event["kind"] in _SOUND_KINDS:
                                        discrepancies.extend(
                                            _music_source_discrepancies(
                                                item,
                                                source_clock_rate,
                                                expected_source_range[0],
                                                expected_source_range[1],
                                                actual_start,
                                                actual_end,
                                            )
                                        )
                                    elif actual_start != expected_source_range[0]:
                                        discrepancies.append("event-source-start")
                                    exclusive_narration_end = (
                                        background is not None
                                        and self._exclusive_narration_end
                                        and event["kind"] == "narration"
                                        and source_clock_rate is not None
                                        and actual_start == expected_source_range[0]
                                        and actual_end == expected_source_range[1] + 1
                                        and _audio_edges_match(
                                            item,
                                            Fraction(
                                                expected_source_range[0]
                                                * source_clock_rate[1],
                                                source_clock_rate[0],
                                            ),
                                            Fraction(
                                                actual_end * source_clock_rate[1],
                                                source_clock_rate[0],
                                            ),
                                        )
                                    )
                                    if (
                                        event["kind"] not in _SOUND_KINDS
                                        and actual_end != expected_source_range[1]
                                        and not exclusive_narration_end
                                        and not (
                                            source_clock_rate
                                            == _QUALIFIED_FRACTIONAL_RATE
                                            and event["kind"] == "source_audio"
                                            and source_record.get("kind") == "audio"
                                            and actual_start
                                            == expected_source_range[0]
                                            == 0
                                            and type(actual_end) is int
                                            and actual_end
                                            == expected_source_range[1] + 1
                                            == record["durationFrames"]
                                            and _fractional_audio_edges_match(
                                                item, actual_end
                                            )
                                        )
                                    ):
                                        discrepancies.append("event-source-end")
                            media_item = item.GetMediaPoolItem()
                        actual_media_id = (
                            media_item.GetMediaId() if media_item is not None else None
                        )
                        if actual_media_id != self.media_id_by_source.get(
                            cast(str, event["sourceId"])
                        ):
                            discrepancies.append("event-media-identity")
                        if item.GetMarkerCustomData(0) != self.expected_stamps.get(
                            event_id
                        ):
                            discrepancies.append("event-custom-data")
                        if getattr(self, "_capture_row_map", False):
                            getter = getattr(item, "GetUniqueId", None)
                            uid = getter() if callable(getter) else None
                            if (
                                not isinstance(uid, str)
                                or not uid.strip()
                                or uid in seen_item_ids
                            ):
                                discrepancies.append("event-item-identity")
                            else:
                                seen_item_ids.add(uid)
                                self._reopened_row_items.append(
                                    {
                                        "eventId": event_id,
                                        "resolveItemId": uid,
                                        "trackId": event["trackId"],
                                        "trackKind": kind,
                                        "trackIndex": index,
                                        "startFrame": item.GetStart(False),
                                        "durationFrames": item.GetDuration(False),
                                        **observe_item_details(item),
                                    }
                                )
                        if event["kind"] == "source_audio" and is_24fps_source_clock:
                            try:
                                self._check_24fps_source_audio(
                                    event, item, check_gain=True
                                )
                            except WorkflowV2Error:
                                discrepancies.append("source-audio-24fps-readback")
                        expected_properties = self.expected_properties.get(event_id, {})
                        if expected_properties:
                            actual_properties = item.GetProperties()
                            if not isinstance(actual_properties, Mapping) or any(
                                not _property_equal(actual_properties.get(key), value)
                                for key, value in expected_properties.items()
                            ):
                                discrepancies.append("event-properties")
                        expected_fades = getattr(self, "expected_fades", {}).get(
                            event_id
                        )
                        if expected_fades is not None:
                            actual_fades = item.GetFades()
                            if not isinstance(actual_fades, Mapping) or any(
                                not _property_equal(actual_fades.get(key), value)
                                for key, value in expected_fades.items()
                            ):
                                discrepancies.append("event-music-fades")
                        if event.get("kind") == "quote_box":
                            try:
                                quote_expected = self.expected_quote_boxes.get(event_id)
                                if quote_expected is None:
                                    raise quote_box_native.QuoteBoxNativeError(
                                        "quote box has no expected controls"
                                    )
                                quote_box_native.verify_quote_box(
                                    item,
                                    quote_expected.values,
                                    timeline_height=self._v2_timeline["height"],
                                    profile=quote_expected.profile,
                                    expected_panel_height=quote_expected.panel_height,
                                )
                            except quote_box_native.QuoteBoxNativeError:
                                discrepancies.append("quote-box")
                        if event.get("kind") == "lower_third":
                            try:
                                self._read_or_configure_lower_third(
                                    event, item, configure=False
                                )
                            except WorkflowV2Error as error:
                                discrepancies.append(f"lower-third: {error}")
                        if event.get("kind") == "table":
                            try:
                                self._read_or_configure_table(
                                    event, item, configure=False
                                )
                            except WorkflowV2Error as error:
                                discrepancies.append(f"table: {error}")
            actual_markers = self.timeline.GetMarkers()
            expected_marker_frames = set(self.timeline_marker_stamps)
            if (
                not isinstance(actual_markers, Mapping)
                or set(actual_markers) != expected_marker_frames
            ):
                discrepancies.append("marker-inventory")
            else:
                for frame, custom in self.timeline_marker_stamps.items():
                    marker_properties = actual_markers[frame]
                    expected_marker_properties = self.expected_markers.get(frame)
                    if (
                        not isinstance(marker_properties, Mapping)
                        or expected_marker_properties is None
                        or any(
                            marker_properties.get(key) != value
                            for key, value in expected_marker_properties.items()
                        )
                    ):
                        discrepancies.append("marker-properties")
                    if self.timeline.GetMarkerCustomData(frame) != custom:
                        discrepancies.append("marker-custom-data")
            self._verify_bins(discrepancies)
            self._verify_media_inventory(view, discrepancies)
            self._verify_v2_transitions(discrepancies)
        except graphic_background_native.GraphicBackgroundError as error:
            discrepancies.append(str(error))
        except (AttributeError, KeyError, TypeError, ValueError):
            discrepancies.append("readback-api")
        if discrepancies:
            self._reopened_row_items = []
        return tuple(dict.fromkeys(discrepancies))

    def reopened_row_observation(self) -> dict[str, Any]:
        """Identity-bound snapshot from the completed post-reopen verify pass."""
        if not self._capture_row_map:
            raise WorkflowV2Error("reopened row observation was not enabled")
        self.assert_current_target()
        project_uid = self.project.GetUniqueId()
        timeline_uid = self.timeline.GetUniqueId()
        if (
            not isinstance(project_uid, str)
            or not project_uid.strip()
            or project_uid != self.expected_project_id
            or not isinstance(timeline_uid, str)
            or not timeline_uid.strip()
            or timeline_uid != self.expected_timeline_id
        ):
            raise WorkflowV2Error(
                "reopened Resolve project or timeline identity differs"
            )
        return {
            "resolveProjectId": project_uid,
            "timelineId": timeline_uid,
            "observed": self._reopened_row_items,
        }

    def _verify_media_inventory(
        self, view: Mapping[str, Any], discrepancies: list[str]
    ) -> None:
        if self._native_otio_imported:
            try:
                self._bind_imported_media(view)
            except (WorkflowV2Error, AttributeError, KeyError, TypeError):
                discrepancies.append("native-otio-media-inventory")
            return
        folder = self.pool.GetRootFolder()
        for name in self.created_bins:
            folder = next(
                (
                    child
                    for child in folder.GetSubFolderList()
                    if child.GetName() == name
                ),
                None,
            )
            if folder is None:
                discrepancies.append("media-bin")
                return
        timeline_item = self.timeline.GetMediaPoolItem()
        timeline_media_id = timeline_item.GetMediaId() if timeline_item else None
        own_timelines = {timeline_media_id}
        if self._bubble_timeline_ids is not None:
            own_timelines.add(self._bubble_timeline_ids[1])
        media = [
            item
            for item in folder.GetClipList()
            if item.GetMediaId() not in own_timelines
        ]
        sources = cast(list[Mapping[str, Any]], view["sources"])
        if len(media) != len(sources):
            discrepancies.append("media-count")
        actual_by_id = {
            item.GetMediaId(): item.GetClipProperty("File Path") for item in media
        }
        for source in sources:
            media_id = self.media_id_by_source.get(cast(str, source["id"]))
            expected_path = (self._v2_root / cast(str, source["path"])).resolve()
            if self._bubble is not None and source["id"] == self._bubble.source_id:
                media_id = self._bubble_media_id
                expected_path = self._bubble.animation.resolve()
            actual_path = actual_by_id.get(media_id)
            if (
                not isinstance(actual_path, str)
                or Path(actual_path).resolve() != expected_path
            ):
                discrepancies.append("media-path")
        if getattr(self, "existing_project_mode", False):
            # Older timelines may legitimately use their own media bins.
            # Verify our unique new bin above, never claim ownership of theirs.
            return
        pending = [self.pool.GetRootFolder()]
        while pending:
            current = pending.pop()
            if current.GetUniqueId() != folder.GetUniqueId() and any(
                item.GetMediaId() != timeline_media_id for item in current.GetClipList()
            ):
                discrepancies.append("unexpected-media")
            pending.extend(current.GetSubFolderList())


def _setting_matches(key: str, expected: str, actual: str) -> bool:
    if key != "timelineFrameRate":
        return actual == expected
    try:
        from decimal import Decimal, InvalidOperation

        return Decimal(actual) == Decimal(expected)
    except (InvalidOperation, ValueError):
        return False


def _property_equal(actual: object, expected: object) -> bool:
    if isinstance(expected, (int, float)) and not isinstance(expected, bool):
        return (
            isinstance(actual, (int, float))
            and not isinstance(actual, bool)
            and abs(float(actual) - float(expected)) <= 1e-6
        )
    return actual == expected


def _source_time_error_samples(
    value: object, expected_seconds: Fraction, sample_rate: int = 48_000
) -> Fraction | None:
    if type(value) is int:
        seconds = Fraction(value)
    elif type(value) is float and math.isfinite(value):
        seconds = Fraction(str(value))
    else:
        return None
    return (seconds - expected_seconds) * sample_rate


def _fractional_audio_edges_match(item: Any, frames: int) -> bool:
    return _audio_edges_match(item, Fraction(0), Fraction(frames * 1001, 24_000))


def _native_music_rate_qualified(
    rate: tuple[int, int],
    view: Mapping[str, Any],
    prepared_stills: frozenset[str],
) -> bool:
    """Admit only the rate/picture pairs a native Studio check measured."""
    if rate == (24, 1):
        return True
    sources = {source["id"]: source for source in view["sources"]}
    # Every picture must be a prepared still: no video, credit or other graphic.
    unmeasured_picture = any(
        kind != "audio"
        and (kind != "still" or event["sourceId"] not in prepared_stills)
        for event in cast(list[Mapping[str, Any]], view["events"])
        if "sourceId" in event
        for kind in [sources.get(event["sourceId"], {}).get("kind")]
    )
    return (
        rate in _NATIVE_STILL_MUSIC_RATES
        and bool(prepared_stills)
        and not unmeasured_picture
    )


def _native_music_build_qualified(
    rate: tuple[int, int], identity: tuple[object, object]
) -> bool:
    """Only the measured Studio build may create music beyond the 24 fps route."""
    return rate == (24, 1) or identity in STILL_WITH_MUSIC_IDENTITIES


def _music_exclusive_end_matches(
    item: Any,
    rate: tuple[int, int] | None,
    start: int,
    end: int,
    actual_end: object,
) -> bool:
    # Studio 21.2 reports an exclusive frame at interior source cuts. Accept
    # it only when the independent source times and speed verify the range.
    return (
        rate in _NATIVE_MUSIC_RATES
        and type(actual_end) is int
        and actual_end == end
        and _audio_edges_match(
            item,
            Fraction(start * rate[1], rate[0]),
            Fraction(end * rate[1], rate[0]),
        )
    )


def _music_record_matches(item: Any, record: Mapping[str, int]) -> bool:
    """Check a placed sound's start and length below frame precision.

    Resolve can hold audio between frames, and its default getters round that
    away: a cue at 200.25 reads 200. The tolerance is far below one 48 kHz
    sample, which is about 0.0005 frames.
    """
    return all(
        type(value) in (int, float) and abs(value - expected) < 1e-4
        for value, expected in (
            (item.GetStart(True), record["startFrame"]),
            (item.GetDuration(True), record["durationFrames"]),
        )
    )


def _music_source_discrepancies(
    item: Any,
    rate: tuple[int, int] | None,
    start: int,
    end: int,
    actual_start: object,
    actual_end: object,
) -> list[str]:
    """Check a placed cue's source frames against the signed inclusive [start, end].

    24 fps keeps the #574/#576 rule: the inclusive end, or Studio 21.2's exclusive
    end when the independent source times and speed verify it. At the other
    measured rates (#658) both end conventions need the exact rational source
    times (`frames * d / n` seconds) and 100% speed, so a cue read back with the
    wrong clock cannot pass on frame numbers alone.
    """
    found: list[str] = []
    if type(actual_start) is not int or actual_start != start:
        found.append("event-source-start")
    if rate == (24, 1):
        if actual_end != end and not _music_exclusive_end_matches(
            item, rate, start, end + 1, actual_end
        ):
            found.append("event-source-end")
        return found
    if rate not in _NATIVE_MUSIC_RATES:
        return [*found, "event-source-end"]
    numerator, denominator = rate
    if type(actual_end) is not int or actual_end not in (end, end + 1):
        found.append("event-source-end")
    if not _audio_time_is_nearest_sample(
        item, "GetSourceStartTime", Fraction(start * denominator, numerator)
    ):
        found.append("event-source-start")
    if not _audio_time_is_nearest_sample(
        item, "GetSourceEndTime", Fraction((end + 1) * denominator, numerator)
    ) or not _audio_speed_matches(item):
        found.append("event-source-end")
    return found


def _audio_time_matches(item: Any, name: str, expected: Fraction) -> bool:
    getter = getattr(item, name, None)
    error = _source_time_error_samples(getter(), expected) if callable(getter) else None
    return error is not None and abs(error) <= 1


def _audio_time_is_nearest_sample(item: Any, name: str, expected: Fraction) -> bool:
    getter = getattr(item, name, None)
    error = _source_time_error_samples(getter(), expected) if callable(getter) else None
    # The reported seconds are a rounded float; the signed edge must be the
    # nearest 48 kHz sample, so one sample off (|error| >= 0.5) is refused.
    return error is not None and abs(error) < Fraction(1, 2)


def _audio_speed_matches(item: Any) -> bool:
    speed = getattr(item, "GetSpeed", None)
    return callable(speed) and _native_speed_matches(speed(), 100)


def _audio_edges_match(item: Any, start: Fraction, end: Fraction) -> bool:
    return (
        _audio_time_matches(item, "GetSourceStartTime", start)
        and _audio_time_matches(item, "GetSourceEndTime", end)
        and _audio_speed_matches(item)
    )


def _native_speed_matches(speed: object, expected_percent: int) -> bool:
    allowed = {
        "Percentage",
        "PitchCorrection",
        "StretchKeyframesToFit",
        "RippleTimeline",
    }
    return (
        type(speed) is dict
        and "Percentage" in speed
        and speed.keys() <= allowed
        and type(speed["Percentage"]) in {int, float}
        and math.isfinite(speed["Percentage"])
        and speed["Percentage"] == expected_percent
        and ("PitchCorrection" not in speed or type(speed["PitchCorrection"]) is bool)
        and all(
            option not in speed
            or (type(speed[option]) is bool and speed[option] is False)
            for option in ("StretchKeyframesToFit", "RippleTimeline")
        )
    )


def _event_source_provenance_matches(
    event: Mapping[str, Any],
    source: Mapping[str, Any],
    manifest_source: Mapping[str, Any],
    *,
    require_hash_binding: bool = True,
) -> bool:
    source_id = event.get("sourceId")
    content_hash = source.get("contentHash")
    manifest_event = event.get("v2Event")
    if (
        not isinstance(source_id, str)
        or source.get("id") != source_id
        or not isinstance(content_hash, str)
        or _CONTENT_HASH.fullmatch(content_hash) is None
        or not isinstance(manifest_event, Mapping)
        or manifest_event.get("eventId") != event.get("id")
    ):
        return False
    if event.get("kind") == "placeholder":
        treatment = manifest_event.get("pictureTreatment")
        provenance = manifest_event.get("provenance")
        if (
            source_id != event.get("id")
            or source.get("kind") != "still"
            or not isinstance(provenance, Mapping)
            or provenance.get("sourceId") is not None
            or not isinstance(treatment, Mapping)
            or treatment.get("kind") not in {"still", "slate"}
        ):
            return False
        if treatment.get("kind") == "still":
            reference = treatment.get("reference")
            return (
                isinstance(reference, Mapping)
                and reference.get("contentHash") == content_hash
            )
        # The verified package binds generated slate bytes to the authored text.
        return True
    if event.get("kind") == "still_credit":
        return (
            source_id == event.get("id")
            and source.get("kind") == "still"
            and manifest_event.get("kind") == "still_credit"
            and isinstance(manifest_event.get("stillCredit"), Mapping)
            and isinstance(manifest_event.get("provenance"), Mapping)
            and manifest_event["provenance"].get("sourceId") is None
        )
    if event.get("kind") in {"quote_box", "lower_third", "table"}:
        field = {
            "quote_box": "quoteBox",
            "lower_third": "lowerThird",
            "table": "table",
        }[event["kind"]]
        return (
            source_id == event.get("id")
            and source.get("kind") == "still"
            and manifest_event.get("kind") == event["kind"]
            and isinstance(manifest_event.get(field), Mapping)
            and isinstance(manifest_event.get("provenance"), Mapping)
            and manifest_event["provenance"].get("sourceId") is None
        )
    if manifest_source.get("id") != source_id:
        return False
    if require_hash_binding and manifest_source.get("deliveredHash") != content_hash:
        return False
    direct_source_id = manifest_event.get("sourceId")
    if direct_source_id is not None and direct_source_id != source_id:
        return False
    provenance = manifest_event.get("provenance")
    if provenance is not None:
        return (
            isinstance(provenance, Mapping) and provenance.get("sourceId") == source_id
        )
    return direct_source_id == source_id


def _fractional_source_range_matches(
    *,
    event: Mapping[str, Any],
    source: Mapping[str, Any],
    manifest_source: Mapping[str, Any],
    preparation_bindings: Mapping[str, Any],
    timeline: Mapping[str, Any],
    actual_start: object,
    actual_end: object,
    source_times: Mapping[str, Any],
    speed: object,
    media_properties: object,
    record_duration: int,
    allow_24fps: bool = False,
    allow_25fps_video: bool = False,
    allow_background_video: bool = False,
    transition_handles: tuple[int, int] = (0, 0),
    exclusive_narration_end: bool = False,
) -> bool:
    """Check measured source clocks against source time and pinned media."""
    try:
        rate = _frame_rate(timeline)
        exclusive_video = (allow_25fps_video is True and rate == (25, 1)) or (
            allow_background_video is True and rate in {(30, 1), (30000, 1001)}
        )
        if rate != _QUALIFIED_FRACTIONAL_RATE and not (
            (allow_24fps is True and rate == (24, 1)) or exclusive_video
        ):
            return False
        if exclusive_video and source.get("kind") != "video":
            return False
        rate_seconds = Fraction(rate[1], rate[0])
        source_id = event.get("sourceId")
        manifest_event = event.get("v2Event")
        if (
            not isinstance(source_id, str)
            or not isinstance(manifest_event, Mapping)
            or not _event_source_provenance_matches(
                event,
                source,
                manifest_source,
                require_hash_binding=not (
                    source.get("kind") == "audio" and event.get("kind") == "narration"
                ),
            )
            or not _positive_int(record_duration)
            or type(actual_start) is not int
            or type(actual_end) is not int
            or not isinstance(source_times, Mapping)
        ):
            return False

        if source.get("kind") == "still":
            try:
                source_start, _source_duration = _frame_range(
                    event.get("sourceRange"), "still event source range"
                )
                if event.get("kind") in {
                    "placeholder",
                    "quote_box",
                    "lower_third",
                    "table",
                    "still_credit",
                }:
                    manifest_start = 0
                    manifest_duration = record_duration
                    if manifest_event.get("sourceRange") is not None:
                        return False
                else:
                    manifest_start, manifest_duration = _manifest_range(
                        manifest_event.get("sourceRange"),
                        "still manifest source range",
                    )
            except WorkflowV2Error:
                return False
            if (
                event.get("kind")
                not in {
                    "primary_visual",
                    "overlay_visual",
                    "placeholder",
                    "quote_box",
                    "lower_third",
                    "table",
                    "still_credit",
                }
                or source_start != 0
                or manifest_start != 0
                or manifest_duration <= 0
                or actual_start < 0
                or actual_start != actual_end
                or not isinstance(media_properties, Mapping)
                or media_properties.get("Frames") != "1"
                or not (
                    _native_speed_matches(speed, 0) or _native_speed_matches(speed, 100)
                )
            ):
                return False
            imported_fps = media_properties.get("FPS")
            if type(imported_fps) not in {str, int, float}:
                return False
            if type(imported_fps) is float and not math.isfinite(imported_fps):
                return False
            try:
                fps = Fraction(str(imported_fps))
                if fps <= 0:
                    return False
            except (ValueError, ZeroDivisionError):
                return False
            start_error = _source_time_error_samples(
                source_times.get("GetSourceStartTime"), Fraction(0)
            )
            end_time = source_times.get("GetSourceEndTime")
            end_errors = (
                _source_time_error_samples(end_time, Fraction(1, 1) / fps),
                _source_time_error_samples(end_time, rate_seconds),
            )
            return (
                start_error is not None
                and abs(start_error) <= 1
                and any(error is not None and abs(error) <= 1 for error in end_errors)
            )

        if source.get("kind") == "audio" and event.get("kind") == "narration":
            narration_audio = manifest_source.get("narrationAudio")
            try:
                view_source_start, view_source_duration = _frame_range(
                    event.get("sourceRange"), "narration view source range"
                )
            except WorkflowV2Error:
                return False
            record_start, authored_duration = _frame_range(
                event.get("recordRange"), "narration record range"
            )
            authored_range = (
                (0, record_duration)
                if manifest_event.get("sourceRange", "missing") is None
                else _manifest_range(
                    manifest_event.get("sourceRange"), "narration manifest source range"
                )
            )
            source_end = view_source_start + view_source_duration
            if (
                (view_source_start, view_source_duration) != authored_range
                or view_source_duration != record_duration
                or record_start < 0
                or not isinstance(narration_audio, Mapping)
                or narration_audio.get("audioHash") != source.get("contentHash")
                or narration_audio.get("sampleRate") != timeline.get("audioSampleRate")
                or narration_audio.get("sampleRate") != 48_000
                or not _positive_int(narration_audio.get("durationSamples"))
                or not _native_speed_matches(speed, 100)
            ):
                return False
            sample_count = cast(int, narration_audio["durationSamples"])
            sample_rate = cast(int, narration_audio["sampleRate"])
            exact_frames = Fraction(sample_count * rate[0], sample_rate * rate[1])
            expected_duration = math.ceil(exact_frames)
            if (
                authored_duration != record_duration
                or expected_duration < source_end
                or actual_start != view_source_start
            ):
                return False
            start_error = _source_time_error_samples(
                source_times.get("GetSourceStartTime"),
                view_source_start * rate_seconds,
                sample_rate,
            )
            eof_error = _source_time_error_samples(
                source_times.get("GetSourceEndTime"),
                Fraction(sample_count, sample_rate),
                sample_rate,
            )
            source_end_error = _source_time_error_samples(
                source_times.get("GetSourceEndTime"),
                source_end * rate_seconds,
                sample_rate,
            )
            return (
                start_error is not None
                and abs(start_error) <= 1
                and (
                    (
                        # The integer getter reads one frame short of the last
                        # frame when the audio ends inside it, and for some
                        # lengths that end exactly on a frame (452 frames at
                        # 24 fps on Studio 21.1.1). The source end time must
                        # then prove the cut reaches EOF. Studio 21.2 can
                        # also report the exclusive end at 23.976 fps.
                        expected_duration == source_end
                        and (
                            actual_end == source_end - 2
                            or (
                                (
                                    rate == _QUALIFIED_FRACTIONAL_RATE
                                    or exclusive_narration_end
                                )
                                and actual_end == source_end
                            )
                        )
                        and eof_error is not None
                        and abs(eof_error) <= 1
                    )
                    or (
                        (
                            actual_end == source_end - 1
                            # Studio 21.2.1 names the frame after the last one (#2557).
                            or (exclusive_narration_end and actual_end == source_end)
                        )
                        and source_end_error is not None
                        and abs(source_end_error) <= 1
                    )
                )
            )

        if source.get("kind") != "video" or event.get("kind") not in {
            "primary_visual",
            "overlay_visual",
        }:
            return False
        try:
            expected_start, expected_duration = _frame_range(
                event.get("sourceRange"), "video event source range"
            )
            manifest_start, manifest_duration = _manifest_range(
                manifest_event.get("sourceRange"), "video manifest source range"
            )
        except WorkflowV2Error:
            return False
        expected_end = expected_start + expected_duration
        manifest_end = manifest_start + manifest_duration
        expected_rate = {"numerator": rate[0], "denominator": rate[1]}
        expected_range = {"startFrame": expected_start, "endFrame": expected_end}
        source_frame_map = manifest_source.get("sourceFrameMap")
        source_mapping = manifest_source.get("sourceTimeMapping")
        event_mapping = manifest_event.get("sourceTimeMapping")
        source_requirement = manifest_source.get("preparationRequirementKey")
        binding = (
            preparation_bindings.get(source_requirement)
            if isinstance(source_requirement, str)
            else None
        )
        verification = (
            binding.get("verification") if isinstance(binding, Mapping) else None
        )
        decoded_frame_count = (
            verification.get("decodedFrameCount")
            if isinstance(verification, Mapping)
            else None
        )
        if exclusive_video:
            native_source_range_matches = (
                actual_start == expected_start and actual_end == expected_end
            )
        elif allow_24fps:
            native_source_range_matches = actual_start == expected_start and (
                actual_end == expected_end
                or (
                    type(decoded_frame_count) is int
                    and expected_end == decoded_frame_count
                    and actual_end == expected_end - 1
                )
            )
        else:
            native_source_range_matches = actual_start in {
                expected_start,
                expected_start - 1,
            } and actual_end in {expected_end, expected_end - 1}
        # A verified CFR derivative supplies its own zero-origin clock. Its
        # original media may have a different rate, origin, and decoded length.
        full_fractional_derivative = (
            rate == _QUALIFIED_FRACTIONAL_RATE
            and isinstance(binding, Mapping)
            and binding.get("mode") == "derived_cfr"
            and expected_start == 0
            and expected_end == decoded_frame_count
        )
        provenance = manifest_event.get("provenance")
        if (
            manifest_start != expected_start
            or manifest_end != expected_end
            or manifest_event.get("sourceRange") != expected_range
            or not isinstance(source_frame_map, Mapping)
            or not isinstance(source_mapping, Mapping)
            or not isinstance(event_mapping, Mapping)
            or not isinstance(binding, Mapping)
            or binding.get("requirementKey") != source_requirement
            or binding.get("timeMapping") != source_mapping
            or event_mapping != source_mapping
            or event_mapping.get("sourceFrameMap") != source_frame_map
            or event_mapping.get("deliveredOrigin")
            != {"numerator": 0, "denominator": 1}
            or event_mapping.get("deliveredRate") != expected_rate
            or not isinstance(verification, Mapping)
            or not isinstance(provenance, Mapping)
            or provenance.get("sourceId") != source_id
            or manifest_source.get("deliveredHash") != source.get("contentHash")
            or verification.get("deliveredHash") != source.get("contentHash")
            or verification.get("decodedFrameRate") != expected_rate
            or type(verification.get("decodedFrameCount")) is not int
            or type(verification.get("probeHash")) is not str
            or verification.get("probeHash")
            != manifest_source.get("deliveredProbeHash")
            or not isinstance(media_properties, Mapping)
            or media_properties.get("Frames")
            != str(verification.get("decodedFrameCount"))
            or not _positive_int(verification.get("decodedFrameCount"))
            or expected_start < 0
            or expected_start >= verification["decodedFrameCount"]
            or expected_end > verification["decodedFrameCount"]
            or actual_start < 0
            or not native_source_range_matches
            or not _native_speed_matches(speed, 100)
        ):
            return False
        if not full_fractional_derivative and (
            event_mapping.get("sourceOrigin") != {"numerator": 0, "denominator": 1}
            or event_mapping.get("sourceRate") != expected_rate
            or source_frame_map.get("decodedPackageFrameRate") != expected_rate
            or decoded_frame_count != source_frame_map.get("decodedPackageFrameCount")
            or verification["probeHash"] != source_frame_map.get("probeHash")
            or verification["probeHash"] != source_frame_map.get("descriptorHash")
            or source_frame_map.get("packageFrameZeroLogicalFrame") != 0
            or source_frame_map.get("packageVideoPtsOrigin")
            != {"numerator": 0, "denominator": 1}
            or source_frame_map.get("loggedTimeAtPackageFrameZero")
            != {"numerator": 0, "denominator": 1}
        ):
            return False
        start_error = _source_time_error_samples(
            source_times.get("GetSourceStartTime"), expected_start * rate_seconds
        )
        end_error = _source_time_error_samples(
            source_times.get("GetSourceEndTime"), expected_end * rate_seconds
        )
        pre, post = transition_handles
        if (
            rate == (24, 1)
            and event["kind"] == "primary_visual"
            and (pre or post)
            and pre >= 0
            and post >= 0
            and actual_start == expected_start
            and actual_end == expected_end
            and expected_duration == record_duration
            and expected_start >= pre
            and type(decoded_frame_count) is int
            and expected_end + post <= decoded_frame_count
        ):
            # Studio 21.1.1 includes the signed dissolve handles in source
            # seconds while source frame getters keep the exact clip trim.
            expanded_start_error = _source_time_error_samples(
                source_times.get("GetSourceStartTime"),
                (expected_start - pre) * rate_seconds,
            )
            expanded_end_error = _source_time_error_samples(
                source_times.get("GetSourceEndTime"),
                (expected_end + post) * rate_seconds,
            )
            if (
                expanded_start_error is not None
                and abs(expanded_start_error) <= 1
                and expanded_end_error is not None
                and abs(expanded_end_error) <= 1
            ):
                return True
        return (
            start_error is not None
            and abs(start_error) <= 1
            and end_error is not None
            and abs(end_error) <= 1
        )
    except (KeyError, TypeError, ValueError, OverflowError, WorkflowV2Error):
        return False


_MEASURED_212_TRANSITION_FRAMES = 24


# Opaque token only the qualified external-CLI caller (build_timeline_once) passes.
# The request's "Local" string is also forwarded by the in-Resolve integration, so
# it cannot prove the measured route.
QUALIFIED_CLI_ROUTE = object()


INTRO_OUTRO_REFUSAL = (
    "The Intro and Outro can be built only in a new 24 fps project, with Studio "
    "21.2.1 build 7 and Local scripting, through the supported CLI route."
)


def _bubble_shot(package: VerifiedPackageV2) -> BubbleShot | None:
    """The Intro's first shot, from the package's own checked files."""
    values = package.intro_outro.get("bubble")
    if values is None:
        return None
    event = next(e for e in package.manifest["events"] if "introBubble" in e)
    if event["sourceRange"]["startFrame"] != 0:
        raise IntroBubbleError("The Intro's first shot must start at its first frame.")
    stem = native_image_motion.native_still_stem(event["eventId"])
    files = {
        "sha256:" + _hash_regular(path, "Intro file")[0]: path
        for path in (package.root / "Media/Intro").glob(f"{stem}.*")
    }
    animation = files.get(values["animationHash"])
    picture = files.get(values["pictureHash"])
    if animation is None or picture is None:
        raise IntroBubbleError("The Intro's packaged files are incomplete.")
    rate = values["animationRate"]
    return BubbleShot(
        event_id=event["eventId"],
        source_id=event["provenance"]["sourceId"],
        values=values,
        animation=animation,
        picture=picture,
        rate=Fraction(rate["numerator"], rate["denominator"]),
        frames=values["animationFrames"],
    )


def _plain_video_timeline(
    view: Mapping[str, Any], *, allow_row_audio: bool = False
) -> bool:
    """The measured picture-and-narration layout, optionally with row sound."""
    events = view["events"]
    permitted = {"primary_visual", "narration"}
    if allow_row_audio:
        permitted.update(_SOUND_KINDS)
    return (
        view["timeline"]["startFrame"] == 0
        and _frame_rate(view["timeline"]) == (24, 1)
        and any(event["kind"] == "primary_visual" for event in events)
        and all(
            event["kind"] in permitted and event.get("pictureTreatment") is None
            for event in events
        )
        and all(source["kind"] in {"video", "audio"} for source in view["sources"])
    )


def _require_studio_2121_build(
    package: VerifiedPackageV2,
    transitions: Sequence[Mapping[str, Any]],
    *,
    existing_project: str | None,
    external_scripting: str | None,
    qualified_route: object | None,
    bar_removal: bool,
    swish_only: bool,
    quote_background: bool = False,
    source_audio_24fps_qualified: bool = False,
) -> None:
    """Keep 21.2.1 admission at the profiles exercised in #2334 and #2550."""
    if existing_project is not None or (
        external_scripting != "Local" or qualified_route is not QUALIFIED_CLI_ROUTE
    ):
        raise WorkflowV2Error(
            "Studio 21.2.1 build 7 requires a new project "
            "through the Local scripting CLI."
        )
    if swish_only:
        return  # The separate #2557 geometry and composition checks still apply.

    view, manifest = package.view, package.manifest
    timeline = view["timeline"]
    events = view["events"]
    kinds = {event["kind"] for event in events}
    sound = bool(kinds & _SOUND_KINDS)
    applied = any(plan["disposition"] == "apply" for plan in transitions)
    mono_narration = all(
        source["narrationAudio"]["channels"] == 1
        for source in manifest["sources"]
        if source.get("narrationAudio") is not None
    )
    # #2572: only an independently measured, exact 24 fps source-audio
    # candidate can extend the existing plain video/narration composition.
    # Never strip source_audio from the actual delivery view or bypass the
    # effect-specific guards (including the Edge Wipe import route).
    if (
        source_audio_24fps_qualified
        and "source_audio" in kinds
        and not bar_removal
        and mono_narration
        and _plain_video_timeline(
            {
                **view,
                "events": [e for e in events if e["kind"] != "source_audio"],
            }
        )
    ):
        return

    # #2550 measured pictures, narration and quote boxes. A separate picture
    # overlay outside the effect intervals uses ordinary video placement.
    if (
        quote_background
        and kinds <= {"primary_visual", "overlay_visual", "narration", "quote_box"}
        and graphic_background_native.overlays_clear_of_graphics(view)
        and mono_narration
        and not applied
    ):
        return
    if (
        _plain_video_timeline(view, allow_row_audio=True)
        and mono_narration
        and highest_sound_lane(view) <= max(SOUND_LANES.values())
        and not (sound and (applied or bar_removal))
        and not (bar_removal and (applied or "narration" in kinds))
    ):
        return

    if (
        _frame_rate(timeline) == _QUALIFIED_FRACTIONAL_RATE
        and (timeline["startFrame"], timeline["width"], timeline["height"])
        == (0, 1920, 1080)
        and len(events) == 2
        and kinds == {"primary_visual", "music"}
        and not applied
        and not bar_removal
    ):
        picture = next(event for event in events if event["kind"] == "primary_visual")
        treatment = picture.get("pictureTreatment")
        if (
            isinstance(treatment, Mapping)
            and treatment.get("framingPolicy") == "cover"
            and treatment.get("imageMotion") == native_image_motion.DEFAULT_IMAGE_MOTION
            and picture["sourceId"] in package.prepared_motion_sources
        ):
            return

    raise WorkflowV2Error(
        "This Build has a rate, media, or effect combination that is not qualified "
        "on Studio 21.2.1 build 7. Use Studio 21.2.0 build 6 for other "
        "supported profiles."
    )


def _require_native_transition_build(
    identity: tuple[object, object],
    plans: Sequence[Mapping[str, Any]],
    *,
    timeline: Mapping[str, Any],
    existing_project: str | None,
    external_scripting: str | None,
    qualified_route: object | None = None,
) -> None:
    """Refuse native Cross Dissolve outside the exactly measured envelope.

    Studio 21.1.1 build 10 keeps its qualified behavior. Studio 21.2.0 build 6
    and 21.2.1 build 7 were measured at 24 fps in fresh projects through Local
    scripting for a 24-frame centered dissolve and a 24-frame frame-zero opening
    fade. Every other input refuses before any native write. The
    messages are fixed text, never SDK data.
    """
    applied = [plan for plan in plans if plan.get("disposition") == "apply"]
    swishes = [plan for plan in applied if is_swish(plan)]
    if swishes:
        if (
            len(swishes) != len(applied)
            or identity not in SWISH_IDENTITIES
            or _frame_rate(timeline) != (24, 1)
            or existing_project is not None
            or external_scripting != "Local"
            or qualified_route is not QUALIFIED_CLI_ROUTE
        ):
            raise WorkflowV2Error(
                "Swish is unavailable for this Build. It requires Studio 21.2.1 "
                "build 7, Local scripting, and a fresh 24 fps timeline with no "
                "other kind of transition, through the supported CLI route. "
                "Change it to Cut to build."
            )
        return
    if applied and _frame_rate(timeline) == _UNVERIFIED_2997_RATE:
        raise WorkflowV2Error("native Cross Dissolve is unqualified at 29.97 fps")
    if (
        any("outgoingEventId" not in plan for plan in applied)
        and identity not in OPENING_FADE_IDENTITIES
    ):
        raise WorkflowV2Error(
            "Opening fades at frame zero require "
            "Resolve Studio 21.1.1 build 10, 21.2.0 build 6, or 21.2.1 build 7."
        )
    if (
        any("outgoingEventId" in plan for plan in applied)
        and identity not in CROSS_DISSOLVE_IDENTITIES
    ):
        raise WorkflowV2Error(
            "native Cross Dissolve requires measured Studio 21.1.1 build 10 "
            "or 21.2.0 build 6 or 21.2.1 build 7"
        )
    if identity not in RESTRICTED_TRANSITION_IDENTITIES:
        return
    if _frame_rate(timeline) != (24, 1):
        raise WorkflowV2Error(
            f"native Cross Dissolve on Studio {identity[0]} build {identity[1]} "
            "is measured only at 24 fps"
        )
    if existing_project is not None:
        raise WorkflowV2Error(
            f"native Cross Dissolve on Studio {identity[0]} build {identity[1]} "
            "is measured "
            "only in a new project"
        )
    if external_scripting != "Local" or qualified_route is not QUALIFIED_CLI_ROUTE:
        raise WorkflowV2Error(
            f"native Cross Dissolve on Studio {identity[0]} build {identity[1]} "
            "is measured "
            "only with Local external scripting from the qualified CLI route"
        )
    frames = _MEASURED_212_TRANSITION_FRAMES
    for plan in applied:
        if "outgoingEventId" not in plan:
            measured = (
                plan.get("alignment") == "right"
                and plan.get("requestedDurationFrames") == frames
                and plan.get("boundaryFrame") == plan.get("startFrame") == 0
                and plan.get("endFrame") == frames
            )
            shape = "a 24-frame frame-zero opening fade"
        else:
            boundary = plan.get("boundaryFrame")
            measured = (
                plan.get("alignment") == "center"
                and plan.get("requestedDurationFrames") == frames
                and _positive_int(boundary)
                and plan.get("startFrame") == boundary - frames // 2
                and plan.get("endFrame") == boundary + frames // 2
            )
            shape = "a 24-frame centered dissolve at a cut"
        if not measured:
            raise WorkflowV2Error(
                f"native Cross Dissolve on Studio {identity[0]} build {identity[1]} "
                "is measured "
                f"only as {shape}"
            )


# Fixed, locally authored texts of the pre-write package guards; the CLI relays
# them instead of a generic "package validation refused".
_FIXED_GUARD_REFUSALS = frozenset(
    {
        "a picture treatment lacks a qualified native mapping",
        "direct native transitions cannot mix with whole-timeline OTIO import",
        "native OTIO mixed plain-still composition is unqualified",
        _ROW_AUDIO_RATE_REFUSAL,
        _ROW_AUDIO_PROJECT_REFUSAL,
        _ROW_AUDIO_BUILD_REFUSAL,
        "native music at this frame rate needs measured Studio 21.2 build 6",
        "native music at this frame rate requires a measured Studio profile",
        "this image motion profile requires the measured Studio 21.2 build",
        "72-frame image motion requires the measured Studio 21.2 build",
        "native OTIO treatment lacks qualification on this Studio build",
    }
)


_GRAPHIC_NAMES = {
    "quote_box": "quote box",
    "lower_third": "lower third",
    "table": "Table",
}
_SOUND_NAMES = {"music": "Music", "row_audio": "sounds added to a row"}


def _music_graphics_refusal(events: Sequence[Mapping[str, Any]]) -> str | None:
    """Say which graphics can't share a build with Music or a row's own sounds."""
    kinds = {event.get("kind") for event in events}
    names = [name for kind, name in _GRAPHIC_NAMES.items() if kind in kinds]
    # Sounds added to a row take the same route as Music.
    sounds = [name for kind, name in _SOUND_NAMES.items() if kind in kinds]
    if not names or not sounds:
        return None
    graphics = " and ".join(f"a {name}" for name in names)
    return (
        f"This script has {graphics} and {' and '.join(sounds)}, which can't be "
        "built together yet. Remove one or the other and build again."
    )


def _require_native_tables(events: Sequence[Mapping[str, Any]]) -> None:
    for event in events:
        if event.get("kind") != "table":
            continue
        original = event.get("v2Event")
        snapshot = original.get("table") if isinstance(original, Mapping) else None
        if not isinstance(snapshot, Mapping):
            raise WorkflowV2Error("EV24 Table is missing its verified values")
        try:
            table_native.require_native_table(snapshot)
        except table_native.TableNativeError as error:
            raise WorkflowV2Error(str(error)) from error


class DeliveryTargetKwargs(TypedDict, total=False):
    assembly_recovery: Mapping[str, Any]
    expected_project_id: str


def run_workflow_delivery_v2(
    resolve: Any,
    attestation_path: Path,
    attestation_sha256: str,
    *,
    action: str = "preflight",
    authorize_new_nonproduction: bool = False,
    external_scripting: str | None = None,
    adapter_factory: Callable[[Any], Any] | None = None,
    allow_fractional_native: bool = False,
    allow_unverified_2997: bool = False,
    stage_observer: Callable[[str, float, bool], None] | None = None,
    existing_project: str | None = None,
    qualified_route: object | None = None,
    quote_template_registry: QuoteTemplateRegistry | None = None,
    assembly_recovery: Mapping[str, Any] | None = None,
    expected_project_id: str | None = None,
) -> dict[str, Any]:
    """Preflight/build one new target, optionally in the named open project."""
    result: dict[str, Any] = {
        "schemaVersion": "vera-injected-delivery-result/v2",
        "deliveryVersion": DELIVERY_VERSION,
        "sourcePins": SOURCE_PINS,
        "startedAt": datetime.now(UTC).isoformat(),
        "pythonVersion": platform.python_version(),
        "action": action,
        "attestationSha256": attestation_sha256,
        "status": "stopped_safely",
        "verified": False,
        "discrepancies": [],
        "partialTargetRetained": False,
    }
    mutation_started = False
    stage = "package validation"
    project_created = False
    observed_stage: str | None = None
    observed_at = 0.0

    def observe_next(label: str | None, *, succeeded: bool = True) -> None:
        nonlocal observed_stage, observed_at
        now = perf_counter()
        if observed_stage is not None and stage_observer is not None:
            stage_observer(observed_stage, max(0.0, now - observed_at), succeeded)
        observed_stage = label
        observed_at = now

    try:
        if assembly_recovery is not None and existing_project is None:
            raise WorkflowV2Error("assembly recovery requires an existing project")
        if expected_project_id is not None and existing_project is None:
            raise WorkflowV2Error("a pinned project ID requires an existing project")
        if action not in {"preflight", "build"}:
            raise WorkflowV2Error("action must be preflight or build")
        if action == "build" and (
            authorize_new_nonproduction is not True
            or external_scripting not in {"None", "Local"}
        ):
            raise WorkflowV2Error("build requires both operator authorizations")
        package = load_verified_package_v2(attestation_path, attestation_sha256)
        manifest, view, attestation = (
            package.manifest,
            package.view,
            package.attestation,
        )
        try:
            _require_native_tables(view["events"])
        except WorkflowV2Error as error:
            # Table errors are fixed messages from local validation, never SDK data.
            result["refusal"] = str(error)
            raise
        timeline = cast(Mapping[str, Any], manifest["timeline"])
        rate = _frame_rate(timeline)
        is_2997 = rate == _UNVERIFIED_2997_RATE
        if allow_unverified_2997 is True and not is_2997:
            result["nativeRateQualified"] = False
            result["refusal"] = "--allow-unverified-2997 requires a 30000/1001 package."
            raise WorkflowV2Error(result["refusal"])
        if action == "build" and any(
            event["kind"] == "wall_of_text" for event in view["events"]
        ):
            result["refusal"] = (
                "Wall of Text needs native Text+ and countdown placement on the Mac."
            )
            raise WorkflowV2Error(result["refusal"])
        if action == "build" and shows_pdf_pictures(view):
            result["refusal"] = NATIVE_REFUSAL
            raise WorkflowV2Error(NATIVE_REFUSAL)
        has_row_audio = (
            any(event.get("kind") == "row_audio" for event in view["events"])
            or highest_sound_lane(view) > SOUND_LANES["music"]
        )
        if has_row_audio:
            if _frame_rate(cast(Mapping[str, Any], manifest["timeline"])) != (24, 1):
                raise WorkflowV2Error(_ROW_AUDIO_RATE_REFUSAL)
            if existing_project is not None:
                raise WorkflowV2Error(_ROW_AUDIO_PROJECT_REFUSAL)
        has_quote_boxes = any(
            event.get("kind") == "quote_box" for event in view["events"]
        )
        quote_templates = (
            _admit_quote_templates(package, quote_template_registry)
            if action == "build" and has_quote_boxes
            else {}
        )
        has_lower_thirds = any(
            event.get("kind") == "lower_third" for event in view["events"]
        )
        has_tables = any(event.get("kind") == "table" for event in view["events"])
        table_setting = table_native.table_setting_path() if has_tables else None
        lower_third_setting: Path | None = None
        if action == "build" and has_lower_thirds:
            try:
                lower_third_setting = (
                    package.root
                    / "Builds"
                    / attestation["buildId"]
                    / lower_third_native.SETTING_REL
                    if package.lower_third_badges
                    else lower_third_native.verify_installed_lower_third()
                )
            except lower_third_native.StudioGraphicError as error:
                raise WorkflowV2Error(str(error)) from error
        bar_removal_opt_in = any(
            isinstance(event, Mapping) and "encodedBars" in event
            for event in manifest.get("events", [])
        )
        has_bar_removal_candidate = any(
            isinstance(event, Mapping)
            and isinstance(event.get("barRemoval"), Mapping)
            and event["barRemoval"].get("decision") == "apply"
            for event in view.get("events", [])
        )
        result.update(
            {
                "buildId": attestation["buildId"],
                "projectName": attestation["projectName"],
                "timelineName": attestation["timelineName"],
                "verification": attestation["verification"],
                "packageVerifiedAt": attestation["verifiedAt"],
                "nativeRateQualified": _native_rate_supported(
                    timeline, allow_fractional_native=allow_fractional_native
                )
                or (
                    is_2997
                    and existing_project is not None
                    and allow_unverified_2997 is True
                ),
            }
        )
        if (
            not result["nativeRateQualified"]
            and action == "build"
            and not (
                is_2997
                and external_scripting == "Local"
                and graphic_background_native.enabled_graphics(view)
            )
        ):
            if is_2997:
                result["refusal"] = _UNVERIFIED_2997_REFUSAL
                raise WorkflowV2Error(_UNVERIFIED_2997_REFUSAL)
            raise WorkflowV2Error(
                "fractional-rate native creation awaits separate qualification"
            )
        has_source_audio = any(
            event.get("kind") == "source_audio" for event in view["events"]
        )
        direct_music = bool(package.intro_outro) or any(
            is_swish(plan) and plan["disposition"] == "apply"
            for plan in manifest.get("transitions", [])
        )
        native_otio = _requires_native_otio(view)
        if direct_music and not _has_image_motion(view):
            # A Swish can't follow a whole-timeline import, so with one, or with an
            # Intro or Outro, music is placed the way narration is (#2559).
            native_otio = False
        transition_plans = tuple(
            cast(list[Mapping[str, Any]], manifest.get("transitions", []))
        )
        wipe_plans = [plan for plan in transition_plans if is_edge_wipe(plan)]
        applied_wipes = [plan for plan in wipe_plans if plan["disposition"] == "apply"]
        direct_transitions = [
            plan
            for plan in transition_plans
            if not is_edge_wipe(plan) and plan["disposition"] == "apply"
        ]
        source_audio_24fps_profile = (
            _source_audio_24fps_candidate(
                package,
                existing_project=existing_project,
                native_otio=native_otio,
                external_scripting=external_scripting,
                qualified_route=qualified_route,
            )
            if has_source_audio
            else None
        )
        source_audio_24fps_admitted = source_audio_24fps_profile is not None and any(
            profile == source_audio_24fps_profile
            for _, profile in SOURCE_AUDIO_24FPS_PROFILES
        )
        source_audio_profile_qualified = _native_source_audio_profile_qualified(
            timeline,
            view,
            allow_fractional_native=allow_fractional_native,
            existing_project=existing_project,
            native_otio=native_otio or bool(applied_wipes),
        )
        result["sourceAudioPresent"] = has_source_audio
        result["sourceAudioNativeQualified"] = False
        if (
            has_source_audio
            and action == "build"
            and not source_audio_profile_qualified
            and not source_audio_24fps_admitted
        ):
            raise WorkflowV2Error(
                "native source-audio requires a measured new-project pair; "
                "24 fps transition source audio awaits native qualification"
            )
        # Every placed sound shares the music gates; A6-A8 have narrower ones too.
        has_music = any(event.get("kind") in _SOUND_KINDS for event in view["events"])
        result["nativeMusicRateQualified"] = (
            not has_music
            or _native_music_rate_qualified(
                _frame_rate(timeline), view, package.prepared_motion_sources
            )
        )
        has_subtitle_tracks = any(
            track.get("kind") == "subtitle" for track in view["tracks"]
        )
        result["nativeSubtitleTracksQualified"] = not has_subtitle_tracks
        if has_subtitle_tracks and action == "build":
            raise WorkflowV2Error(
                "native subtitle-track creation awaits separate qualification"
            )
        manifest_source_by_id = {
            source["id"]: source
            for source in cast(list[Mapping[str, Any]], manifest["sources"])
            if isinstance(source.get("id"), str)
        }
        fractional_rate = _frame_rate(timeline) == _QUALIFIED_FRACTIONAL_RATE
        unsupported_treatments = [
            event
            for event in view["events"]
            if not _native_treatment_supported(
                event,
                next(
                    source
                    for source in view["sources"]
                    if source["id"] == event["sourceId"]
                ),
            )
            or (
                fractional_rate
                and _fractional_multiframe_still(
                    event, manifest_source_by_id.get(event.get("sourceId"))
                )
            )
        ]
        result["nativePictureTreatmentsQualified"] = not unsupported_treatments
        if unsupported_treatments and action == "build":
            raise WorkflowV2Error(
                "a picture treatment lacks a qualified native mapping"
            )
        wipe_incompatible = bool(applied_wipes) and (
            native_otio
            or has_bar_removal_candidate
            or bool(direct_transitions)
            or timeline["startFrame"] != 0
            or any(
                event["kind"]
                not in (
                    {"primary_visual", "narration", "source_audio"}
                    if source_audio_24fps_admitted
                    else {"primary_visual", "narration"}
                )
                for event in view["events"]
            )
            or any(
                source["kind"] not in {"video", "audio"} for source in view["sources"]
            )
            or any(
                event["gainDb"] is not None
                and not (
                    source_audio_24fps_admitted and event["kind"] == "source_audio"
                )
                for event in view["events"]
            )
            or any(
                source["narrationAudio"]["channels"] != 1
                for source in manifest["sources"]
                if source.get("narrationAudio") is not None
            )
        )
        native_otio = native_otio or bool(applied_wipes)
        if direct_transitions and native_otio and not applied_wipes:
            raise WorkflowV2Error(
                "direct native transitions cannot mix with whole-timeline OTIO import"
            )
        result["nativeOtioMotionRoute"] = native_otio
        if existing_project is not None and native_otio and not applied_wipes:
            raise WorkflowV2Error(
                "whole-timeline native OTIO is unsafe inside an existing project"
            )
        result["nativeOtioMixedStillsQualified"] = not (
            native_otio and _native_otio_has_unqualified_plain_stills(view)
        )
        if not result["nativeOtioMixedStillsQualified"] and action == "build":
            raise WorkflowV2Error(
                "native OTIO mixed plain-still composition is unqualified"
            )
        if not result["nativeMusicRateQualified"] and action == "build":
            raise WorkflowV2Error(
                "native music at this frame rate requires a measured Studio profile"
            )
        if resolve is None:
            raise RuntimeError("Resolve did not inject an API object")
        factory = adapter_factory or PublicResolveAdapter
        stage = "Resolve connection preflight"
        adapter = factory(resolve)
        connected = adapter.connected_facts()
        result["connected"] = (
            asdict(connected)
            if hasattr(connected, "__dataclass_fields__")
            else connected
        )
        edition = getattr(connected, "edition", None)
        version = getattr(connected, "version", None)
        build = getattr(connected, "build", None)
        connected_identity = (version, build)
        show_items = package.intro_outro.get("items", [])
        show_bookends = {item["kind"] for item in show_items}
        bookend_rows = {
            row_id
            for item in show_items
            if isinstance(row_id := item.get("rowId"), str) and row_id
        }
        # Measured with the Intro's two Swishes, and separately with Outro alone.
        combined_background_qualified = (
            len(bookend_rows) == len(show_items)
            and (
                show_bookends == {"intro", "outro"}
                or (show_bookends == {"outro"} and not direct_transitions)
            )
            and not native_otio
            and existing_project is None
            and qualified_route is QUALIFIED_CLI_ROUTE
            and rate == (24, 1)
            and (timeline["width"], timeline["height"]) == (1920, 1080)
            and all(is_swish(plan) for plan in direct_transitions)
        )
        if direct_music and not combined_background_qualified:
            graphic_background = None
            skipped_backgrounds = len(graphic_background_native.enabled_graphics(view))
        else:
            graphic_background, skipped_backgrounds = graphic_background_native.select(
                view,
                connected_identity,
                external_scripting,
                accept_segments=(
                    graphic_background_native.direct_music_background_filter(
                        view, direct_transitions, bookend_rows
                    )
                    if direct_music
                    else None
                ),
            )
        if skipped_backgrounds:
            result["graphicBackgroundWarning"] = {
                "code": "GRAPHIC_BACKGROUND_RESOLVE_UNAVAILABLE",
                "count": skipped_backgrounds,
                "message": (
                    "The blurred and darkened background behind "
                    f"{skipped_backgrounds} "
                    f"{'graphic' if skipped_backgrounds == 1 else 'graphics'} "
                    "is unavailable in this Resolve Build. "
                    "The build leaves those backgrounds as they are."
                ),
            }
        if graphic_background is not None and is_2997:
            result["nativeRateQualified"] = True
        if not result["nativeRateQualified"] and action == "build":
            result["refusal"] = _UNVERIFIED_2997_REFUSAL
            raise WorkflowV2Error(_UNVERIFIED_2997_REFUSAL)
        settings = _project_settings(timeline)
        # The decimal setting is only Resolve's API label. Keep the rational
        # clock for all timing, and check the open project's label in preflight.
        if not result["nativeRateQualified"] and not (
            is_2997 and existing_project is not None
        ):
            settings.pop("timelineFrameRate", None)
        accepted_identities = (
            INTRO_OUTRO_IDENTITIES if package.intro_outro else BUILD_IDENTITIES
        )
        if (
            edition != "studio"
            or not getattr(connected, "scripting_available", False)
            or getattr(connected, "suffix", "")
            or connected_identity not in accepted_identities
        ):
            result["refusal"] = unsupported_resolve_message(
                edition, version, build, accepted_identities
            )
            if edition == "free" or (
                edition == "studio"
                and version
                and build is not None
                and (
                    getattr(connected, "suffix", "")
                    or connected_identity not in accepted_identities
                )
            ):
                result["reasonCode"] = BuildProblemCode.UNSUPPORTED_RESOLVE
            # An unavailable connection does not establish the edition or build.
            raise RuntimeError(result["refusal"])
        # Preserve the measured Swish-only direct route, including named Cuts.
        swish_only = (
            (package.swish_cut or any(is_swish(plan) for plan in transition_plans))
            and not native_otio
            and all(is_swish(plan) for plan in direct_transitions)
            and not any(event["kind"] == "row_audio" for event in view["events"])
        )
        if (
            graphic_background is None
            and native_image_motion.quote_background_motion_format(
                timeline["width"], timeline["height"], rate
            )
            and package.prepared_motion_sources
        ):
            raise WorkflowV2Error(
                "native image motion at this format requires the measured "
                "Studio 21.2.1 quote background profile"
            )
        # Only an applied native effect needs the qualified route. Named Cuts
        # remain in transition_plans for reopened inventory verification.
        if applied_wipes and (
            connected_identity not in EDGE_WIPE_IDENTITIES
            or existing_project is not None
            or external_scripting != "Local"
            or qualified_route is not QUALIFIED_CLI_ROUTE
            or _frame_rate(timeline) != (24, 1)
            or wipe_incompatible
        ):
            result["refusal"] = (
                "Edge Wipe is unavailable for this Build. It requires Studio 21.2.0 "
                "build 6 or 21.2.1 build 7, Local scripting, and a fresh 24 fps "
                "picture-and-narration "
                "timeline through the supported CLI route. Change to Cut to build."
            )
            if applied_wipes and has_bar_removal_candidate:
                result["refusal"] = (
                    "Edge Wipe is unavailable with black-bar removal in the same "
                    "Build. Change Edge Wipe to Cut to build."
                )
            raise WorkflowV2Error(result["refusal"])
        bar_removal_runtime_reason: str | None = None
        if has_bar_removal_candidate:
            if native_otio:
                bar_removal_runtime_reason = "native_otio_route_unproven"
            elif connected_identity not in BAR_REMOVAL_IDENTITIES or (
                connected_identity == STUDIO_21_2_1
                and (swish_only or graphic_background is not None)
            ):
                bar_removal_runtime_reason = "resolve_build_unproven"
            elif existing_project is not None:
                result["barRemovalProjectScaling"] = "existing_project_readback"
        result["barRemovalOptIn"] = bar_removal_opt_in
        result["barRemovalNativeQualified"] = (
            has_bar_removal_candidate and bar_removal_runtime_reason is None
        )
        if has_row_audio and connected_identity not in ROW_AUDIO_IDENTITIES:
            raise WorkflowV2Error(_ROW_AUDIO_BUILD_REFUSAL)
        if (
            action == "build"
            and has_music
            and not _native_music_build_qualified(
                _frame_rate(timeline), connected_identity
            )
        ):
            raise WorkflowV2Error(
                "native music at this frame rate needs measured Studio 21.2 build 6"
            )
        if has_source_audio:
            result["sourceAudioNativeQualified"] = (
                source_audio_profile_qualified
                and connected_identity in SOURCE_AUDIO_IDENTITIES
            ) or (
                source_audio_24fps_profile is not None
                and (connected_identity, source_audio_24fps_profile)
                in SOURCE_AUDIO_24FPS_PROFILES
            )
            if action == "build" and not result["sourceAudioNativeQualified"]:
                raise WorkflowV2Error(
                    "native source-audio requires a measured Studio identity "
                    "and exact route"
                )
        if (
            native_otio
            and not applied_wipes
            and connected_identity in IMAGE_MOTION_IDENTITIES
            and connected_identity not in EXPANDED_STILL_OTIO_IDENTITIES
        ):
            if has_music and has_tables:
                # Only the Table; quote boxes and lower thirds keep their route here.
                result["refusal"] = _music_graphics_refusal(
                    [
                        event
                        for event in view["events"]
                        if event["kind"] == "table" or event["kind"] in _SOUND_KINDS
                    ]
                )
                raise WorkflowV2Error(
                    "native OTIO treatment lacks qualification on this Studio build"
                )
            if package.prepared_motion_sources or (
                _frame_rate(timeline) != (24, 1)
                and any(
                    isinstance(picture := event.get("pictureTreatment"), Mapping)
                    and "imageMotion" in picture
                    for event in view["events"]
                )
            ):
                raise WorkflowV2Error(
                    "this image motion profile requires the measured Studio 21.2 build"
                )
            if any(
                event["recordRange"]["durationFrames"] == 72
                and isinstance(picture := event.get("pictureTreatment"), Mapping)
                and "imageMotion" in picture
                for event in view["events"]
            ):
                raise WorkflowV2Error(
                    "72-frame image motion requires the measured Studio 21.2 build"
                )
        elif native_otio and not applied_wipes:
            # The package separately checks the prepared still recipe and A5 PCM.
            stills = [
                event
                for event in view["events"]
                if isinstance(picture := event.get("pictureTreatment"), Mapping)
                and "imageMotion" in picture
            ]
            if (
                connected_identity not in EXPANDED_STILL_OTIO_IDENTITIES
                or (stills and connected_identity not in IMAGE_MOTION_IDENTITIES)
                or (
                    has_music
                    and (
                        any(
                            event["sourceId"] not in package.prepared_motion_sources
                            for event in stills
                        )
                        or has_quote_boxes
                        or has_lower_thirds
                        or has_tables
                        or not result["nativeMusicRateQualified"]
                    )
                )
                or (not has_music and not stills)
                or any(
                    event["pictureTreatment"]["imageMotion"]
                    not in (native_image_motion.DEFAULT_IMAGE_MOTION, {"mode": "none"})
                    for event in stills
                )
            ):
                refusal = _music_graphics_refusal(view["events"])
                if refusal is not None:
                    result["refusal"] = refusal
                raise WorkflowV2Error(
                    "native OTIO treatment lacks qualification on this Studio build"
                )
        if package.intro_outro and (
            _frame_rate(timeline) != (24, 1)
            or existing_project is not None
            or external_scripting != "Local"
            or qualified_route is not QUALIFIED_CLI_ROUTE
        ):
            result["refusal"] = INTRO_OUTRO_REFUSAL
            raise WorkflowV2Error(INTRO_OUTRO_REFUSAL)
        if package.intro_outro and (
            native_otio
            or has_bar_removal_candidate
            or any(not is_swish(plan) for plan in direct_transitions)
            or any(event["kind"] == "row_audio" for event in view["events"])
        ):
            result["refusal"] = (
                "An Intro or Outro needs direct delivery with Swish or Cut and "
                "cannot be combined with native OTIO, black-bar removal or row audio."
            )
            raise WorkflowV2Error(result["refusal"])
        try:
            bubble = _bubble_shot(package)
            if bubble is not None:
                require_fonts(
                    resolve,
                    bubble.values["title"],
                    require_installed_title(bubble.values["title"]),
                )
        except IntroBubbleError as error:
            result["refusal"] = str(error)
            raise WorkflowV2Error(str(error)) from error
        if direct_transitions:
            try:
                _require_native_transition_build(
                    connected_identity,
                    direct_transitions,
                    timeline=timeline,
                    existing_project=existing_project,
                    external_scripting=external_scripting,
                    qualified_route=qualified_route,
                )
            except WorkflowV2Error as error:
                # Fixed, locally authored text; the CLI relays it to the writer.
                result["refusal"] = str(error)
                raise
        # Keep the effect-specific recovery instructions above the version gate.
        if connected_identity == STUDIO_21_2_1 and not package.intro_outro:
            try:
                _require_studio_2121_build(
                    package,
                    transition_plans,
                    existing_project=existing_project,
                    external_scripting=external_scripting,
                    qualified_route=qualified_route,
                    bar_removal=has_bar_removal_candidate,
                    swish_only=swish_only,
                    quote_background=graphic_background is not None,
                    source_audio_24fps_qualified=(
                        source_audio_24fps_profile is not None
                        and (connected_identity, source_audio_24fps_profile)
                        in SOURCE_AUDIO_24FPS_PROFILES
                    ),
                )
            except WorkflowV2Error as error:
                result["refusal"] = str(error)
                raise
        otio_path = _verify_native_otio_plan(package) if native_otio else None
        result["manualCompletion"] = list(adapter.probe(settings))
        stage = "new target collision check"
        if existing_project is None:
            adapter.check_project_name_available(attestation["projectName"])
        else:
            target_kwargs: DeliveryTargetKwargs = {}
            if expected_project_id is not None:
                target_kwargs["expected_project_id"] = expected_project_id
            if assembly_recovery is not None:
                target_kwargs["assembly_recovery"] = assembly_recovery
            adapter.preflight_existing_project(
                existing_project,
                settings,
                attestation["timelineName"],
                **target_kwargs,
            )
            result["projectName"] = existing_project
            if has_bar_removal_candidate and bar_removal_runtime_reason is None:
                try:
                    scaling = adapter.project.GetSetting(
                        "timelineInputResMismatchBehavior"
                    )
                except Exception:
                    scaling = None
                if scaling != "scaleToFit":
                    bar_removal_runtime_reason = "project_scaling_unproven"
                    result["barRemovalNativeQualified"] = False
                else:
                    result["barRemovalProjectScaling"] = scaling
        if action == "preflight":
            # Preflight is a separate read-only invocation, not an exemption
            # for the next build's independent entry validation.
            if (
                load_verified_package_v2(attestation_path, attestation_sha256)
                != package
            ):
                raise PackageChangedError("package changed during preflight")
            result["status"] = "preflight_passed"
            result["message"] = "The immutable v2 package passed read-only preflight."
            if has_bar_removal_candidate and bar_removal_runtime_reason is not None:
                result["barRemovalSkipReason"] = bar_removal_runtime_reason
            if not result["nativeRateQualified"]:
                result["nativeRateLimitation"] = (
                    _UNVERIFIED_2997_REFUSAL
                    if is_2997
                    else "24000/1001 is not natively qualified."
                )
            return result

        native_bound_path: Path | None = None
        native_bound_digest: str | None = None
        if native_otio:
            if otio_path is None:
                raise WorkflowV2Error("attested native OTIO is missing")
            stage = "bind exact native OTIO media to host"
            native_bound_path, native_bound_digest = _bind_native_otio_media_to_host(
                package, otio_path, attestation_path, attestation_sha256, applied_wipes
            )
            result["nativeBoundOtioSha256"] = native_bound_digest

        cast(Any, adapter)._v2_root = package.root
        cast(Any, adapter)._v2_timeline = timeline
        cast(Any, adapter)._v2_tracks = tuple(dict(track) for track in view["tracks"])
        cast(Any, adapter)._v2_sources = {
            source["id"]: source for source in view["sources"]
        }
        cast(Any, adapter)._v2_manifest_sources = {
            source["id"]: source for source in manifest["sources"]
        }
        cast(Any, adapter)._v2_preparation_bindings = {
            binding["requirementKey"]: binding
            for binding in manifest["preparationBindings"]
        }
        cast(Any, adapter).quote_templates = quote_templates
        cast(Any, adapter).lower_third_setting_path = lower_third_setting
        cast(Any, adapter).table_setting_path = table_setting
        if lower_third_setting is not None:
            cast(
                Any, adapter
            ).lower_third_badge_hashes = package.lower_third_badge_hashes
            cast(Any, adapter).lower_third_badges = package.lower_third_badges
        cast(Any, adapter)._v2_graphic_background = graphic_background
        cast(Any, adapter)._v2_transition_plans = transition_plans
        cast(Any, adapter)._bubble = bubble
        cast(Any, adapter)._v2_view_events = tuple(view["events"])
        cast(Any, adapter)._exclusive_narration_end = (
            connected_identity in SWISH_IDENTITIES
        )

        def mutate(method: Callable[..., Any], *arguments: Any, label: str) -> Any:
            nonlocal mutation_started, stage
            stage = label
            # Read-only Resolve preflight can take time after the entry check.
            # Revalidate once just before the first native write, not per clip.
            if not mutation_started and (
                load_verified_package_v2(attestation_path, attestation_sha256)
                != package
            ):
                raise PackageChangedError("package changed before first native write")
            if native_bound_path is not None and (
                _digest(_read_regular(native_bound_path, "native import file"))
                != native_bound_digest
            ):
                raise WorkflowV2Error("host-local native OTIO changed before mutation")
            if mutation_started:
                adapter.assert_current_target()
            mutation_started = True
            return method(*arguments)

        observe_next("build")
        if existing_project is None:
            mutate(
                adapter.create_project,
                attestation["projectName"],
                label="create project",
            )
            project_created = True
            mutate(adapter.configure_project, settings, label="configure project")
        if (
            has_bar_removal_candidate
            and bar_removal_runtime_reason is None
            and existing_project is None
        ):
            try:
                scaling = adapter.project.GetSetting("timelineInputResMismatchBehavior")
            except Exception:
                scaling = None
            if scaling != "scaleToFit":
                bar_removal_runtime_reason = "project_scaling_unproven"
                result["barRemovalNativeQualified"] = False
            else:
                result["barRemovalProjectScaling"] = scaling

        bar_removal_allowed = (
            has_bar_removal_candidate and bar_removal_runtime_reason is None
        )
        cast(Any, adapter)._bar_removal_runtime_enabled = bar_removal_allowed
        runtime_view = view
        bar_removal_outcomes: list[dict[str, Any]] = []
        runtime_events: list[Mapping[str, Any]] = []
        for event in cast(list[Mapping[str, Any]], view["events"]):
            removal = event.get("barRemoval")
            if not isinstance(removal, Mapping):
                runtime_events.append(event)
                continue
            effective = dict(removal)
            if removal.get("decision") == "apply" and not bar_removal_allowed:
                effective = {
                    "decision": "skip",
                    "reason": bar_removal_runtime_reason
                    or "native_transform_unavailable",
                    "detectionHash": removal["detectionHash"],
                }
            runtime_event = dict(event)
            runtime_event["barRemoval"] = effective
            runtime_events.append(runtime_event)
            if effective.get("decision") == "apply":
                bar_removal_outcomes.append(
                    {
                        "eventId": event["id"],
                        "decision": "applied",
                        "zoom": effective["zoom"],
                        "detectionHash": effective["detectionHash"],
                    }
                )
            else:
                bar_removal_outcomes.append(
                    {
                        "eventId": event["id"],
                        "decision": "skipped",
                        "reason": effective["reason"],
                        "detectionHash": effective["detectionHash"],
                    }
                )
        if runtime_events != view["events"]:
            runtime_view = {**view, "events": runtime_events}
        if bar_removal_outcomes:
            result["barRemovalOutcomes"] = bar_removal_outcomes
        if native_otio:
            # Import the whole attested OTIO once. AppendToTimeline's still
            # duration is not exact on Studio, and mixing the two routes would
            # duplicate clips, gaps and markers. There is no fallback/retry.
            if native_bound_path is None:
                raise WorkflowV2Error("native OTIO was not independently checked")
            mutate(
                adapter.import_verified_otio,
                native_bound_path,
                runtime_view,
                attestation["timelineName"],
                label="import exact native OTIO",
            )
            # Reauthenticate the imported input immediately after the one-shot
            # native call; a swapped package path cannot silently persist.
            if (
                load_verified_package_v2(attestation_path, attestation_sha256)
                != package
                or _verify_native_otio_plan(package) != otio_path
                or _digest(_read_regular(native_bound_path, "native import file"))
                != native_bound_digest
            ):
                raise WorkflowV2Error("native OTIO changed during one-shot import")
        else:
            if assembly_recovery is not None:
                mutate(
                    adapter.recover_failed_assembly, label="recover failed assembly bin"
                )
            mutate(
                adapter.create_bin,
                "VERA Studio Assembly"
                if existing_project is None
                else f"VERA {attestation['timelineName']}",
                label="create assembly bin",
            )
            mutate(
                adapter.create_bin, "Package Media", label="create package media bin"
            )
            sources = [
                (
                    cast(str, source["id"]),
                    _package_path(package.root, source["path"], "delivery source"),
                )
                for source in view["sources"]
            ]
            mutate(adapter.import_media, sources, label="import package media")
            if bubble is not None:
                mutate(adapter.create_bubble, label="create the Intro bubble")
            mutate(
                adapter.create_timeline,
                attestation["timelineName"],
                label="create timeline",
            )
            mutate(
                adapter.configure_tracks,
                # Direct music and blur copies both need the gap tracks.
                _native_otio_transport_tracks(view)
                if has_music or graphic_background is not None
                else view["tracks"],
                label="configure tracks",
            )
            for event in runtime_view["events"]:
                mutate(adapter.place_event, event, label="place timeline event")
        for marker in view["markers"]:
            mutate(adapter.add_v2_marker, marker, label="add timeline marker")
        for plan in direct_transitions:
            mutate(
                adapter.apply_v2_transition,
                plan,
                label="apply signed picture transition",
            )
        if graphic_background is not None:
            mutate(
                graphic_background_native.place,
                graphic_background,
                runtime_view,
                adapter.timeline,
                adapter.pool,
                package.root.parent,
                adapter.assert_current_target,
                label="place linked graphic backgrounds",
            )
        observe_next("save/reopen")
        mutate(
            adapter.save_close_reopen,
            existing_project or attestation["projectName"],
            label="save close and reopen",
        )
        observe_next("verify")
        if existing_project is not None:
            adapter.assert_current_target()
        adapter._capture_row_map = True
        discrepancies = tuple(adapter.verify(runtime_view))
        if existing_project is not None:
            adapter.assert_current_target()
        if not discrepancies:
            stage = "reopened row observation"
            observation = adapter.reopened_row_observation()
            map_value = make_row_timeline_map(
                manifest,
                runtime_view,
                observation["observed"],
                project_name=existing_project or attestation["projectName"],
                resolve_project_id=observation["resolveProjectId"],
                timeline_name=attestation["timelineName"],
                timeline_id=observation["timelineId"],
                version=2,
            )
        stage = "final package validation"
        if load_verified_package_v2(attestation_path, attestation_sha256) != package:
            raise PackageChangedError(
                "package changed during native delivery or readback"
            )
        observe_next(None, succeeded=not discrepancies)
        result["discrepancies"] = list(discrepancies)
        if details := getattr(adapter, "source_range_details", None):
            result["sourceRangeDetails"] = list(details)
        result["verified"] = not discrepancies
        result["status"] = "verified" if not discrepancies else "verification_failed"
        if not discrepancies:
            result["rowTimelineMap"] = map_value
        result["partialTargetRetained"] = bool(discrepancies)
        if discrepancies:
            result["message"] = (
                "Resolve readback differed; the partial target was retained."
            )
        elif existing_project is not None:
            result["message"] = (
                "The new timeline was saved and verified against the v2 package."
            )
        else:
            result["message"] = (
                "The new project was saved and verified against the v2 package."
            )
    except Exception as error:
        if observed_stage is not None:
            observe_next(None, succeeded=False)
        if existing_project is not None and not mutation_started:
            safe_refusals = {
                "existing project timeline count is unavailable",
                "existing project timeline inventory is unavailable",
                "existing timeline identity is unavailable",
                "existing project has ambiguous timeline identities",
                "named existing project must be uniquely listed and open",
                "named existing project has no unique identity",
                "the open Resolve project differs from the pinned project",
                "existing project setting is unavailable",
                "existing project rate or settings differ from script",
                "new timeline name collides with an existing timeline",
                "existing project has no available media pool",
                "new VERA media bin name already exists",
                "failed assembly recovery is not safely verified",
                "media bin identity is unavailable",
                "media bin inventory is unavailable",
                "media bin clip identities are unavailable",
                "current project changed; refusing native mutation",
                "existing project timeline inventory changed",
                "whole-timeline native OTIO is unsafe inside an existing project",
            }
            # Only fixed, locally authored errors reach output, never SDK data.
            if str(error) in safe_refusals:
                result["refusal"] = str(error)
        if not mutation_started and str(error) in _FIXED_GUARD_REFUSALS:
            result.setdefault("refusal", str(error))
        if existing_project is not None and stage == "import package media":
            try:
                recovery = adapter.failed_assembly_receipt()
                if recovery is not None:
                    result["failedAssemblyRecovery"] = recovery
            except Exception:
                # Unknown identity or changed inventory: retain the partial
                # target, but do not authorize a later recovery.
                pass
        result["status"] = "mutation_failed" if mutation_started else "stopped_safely"
        result["partialTargetRetained"] = mutation_started
        if isinstance(error, (WorkflowV2Error, StudioSpikeError)):
            if project_created or (
                mutation_started
                and existing_project is None
                and "projectName" in result
                and isinstance(adapter, AcceptedDeliveryAdapter)
                and adapter.created_project_name == result["projectName"]
            ):
                result["reasonCode"] = BuildProblemCode.STOPPED_PARTWAY
            elif not mutation_started:
                if isinstance(error, PackageChangedError):
                    result["reasonCode"] = BuildProblemCode.PACKAGE_CHANGED
                elif "buildId" in result:
                    result.setdefault(
                        "reasonCode", BuildProblemCode.STOPPED_BEFORE_RESOLVE
                    )
        result["failureType"] = type(error).__name__
        result["failureStage"] = stage
        result["message"] = (
            "Resolve stopped during delivery; the named partial target was retained."
            if mutation_started
            else "Delivery stopped before changing Resolve."
        )
        result["discrepancies"] = (
            [
                error.code
                if isinstance(error, SwishRefusal)
                else "native-delivery-failure"
            ]
            if mutation_started
            else []
        )
    finally:
        result["finishedAt"] = datetime.now(UTC).isoformat()
    return result
