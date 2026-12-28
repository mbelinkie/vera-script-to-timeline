"""Stage and inspect exact captured article frames; not a native delivery claim."""

from __future__ import annotations

import hashlib
import json
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .article_frame_render import ArticleFrameRenderer
from .build_compiler_bridge import invoke_bridge
from .build_composition import FrozenBuildSnapshot
from .build_jobs import BuildJobError, NeedsAction, publish_immutable_output
from .build_stage_receipt import canonical_json, hash_file
from .native_image_motion import MAX_STILL_PNG_BYTES

# One budget across all occurrences, not one allowance per shot.
MAX_BUILD_FRAMES = 18_000
MAX_BUILD_BYTES = 4 * 1024**3
MAX_BUILD_SECONDS = 600


def _digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _safe(path: Path) -> None:
    if not path.is_absolute() or any(p.is_symlink() for p in (path, *path.parents)):
        raise BuildJobError("untrusted article staging path")


def has_article_intent(document: Path) -> bool:
    # Parse JSON rather than searching the raw bytes (keys may be escaped).
    blocks = json.loads(document.read_bytes())["activeDraft"]["blocks"]
    for block in blocks:
        if block.get("resolveCut"):
            continue  # The accepted Resolve cut replaces these authored visuals.
        if block["type"] == "visual_only":
            visuals = [block, *block.get("additionalVisuals", [])]
        elif block["type"] == "narration" and block["state"] == "active":
            sequence = block.get("primaryVisualSequence") or {}
            visuals = [
                slot for slot in sequence.get("slots", []) if slot["kind"] == "content"
            ] + block.get("overlayEvents", [])
        else:
            continue
        if any(visual["payload"].get("articlePresentation") for visual in visuals):
            return True
    return False


def _stage_article_inventory(
    snapshot: FrozenBuildSnapshot,
    dependencies: Path,
    directory: Path,
    *,
    renew: Callable[[], None],
    verify_only: bool,
    minimum_free_bytes: int = 0,
) -> tuple[Path, dict[str, Any]] | None:
    """Bind one immutable frame inventory to the actual post-preparation plan.

    Inspection re-plans from frozen inputs, rechecks each original raster and
    frame hash, and rejects extra/missing files. The caller's stage receipt
    must pin the returned inventory; it is not yet a compiler delivery.
    """
    _safe(directory)
    index = directory / "inventory.json"
    _safe(index)
    document = snapshot.build_document
    response = invoke_bridge("article-plan", document, dependencies)
    entries = response.result["entries"]
    if not entries:
        if directory.exists():
            raise BuildJobError("unexpected article frame inventory")
        return None
    if not directory.is_relative_to(snapshot.write_root):
        raise BuildJobError("article output outside frozen build root")
    raw_dependencies = dependencies.read_bytes()
    if _digest(raw_dependencies) != response.dependencies_sha256:
        raise BuildJobError("article dependencies changed after planning")
    timeline = json.loads(raw_dependencies)["timeline"]
    output = (timeline["width"], timeline["height"])
    count = sum(
        e["plan"]["recordRange"]["endFrame"] - e["plan"]["recordRange"]["startFrame"]
        for e in entries
    )
    if not 0 < count <= MAX_BUILD_FRAMES:
        raise NeedsAction("article frames exceed the per-Build staging budget")
    published: dict[str, Any] = {}
    if verify_only:
        hash_file(index)
        if index.stat().st_size > 8_000_000:
            raise BuildJobError("article frame inventory exceeds limit")
        try:
            published = json.loads(index.read_bytes())
            if not isinstance(published, dict) or not isinstance(
                published.get("shots"), list
            ):
                raise ValueError("invalid article frame inventory")
            if any(
                not isinstance(item, dict) or not isinstance(item.get("frames"), list)
                for item in published["shots"]
            ):
                raise ValueError("invalid article shot inventory")
        except (ValueError, OSError) as error:
            raise BuildJobError("invalid article frame inventory") from error
    started = time.monotonic()
    total_bytes = 0
    shots = []
    expected_dirs = {"inventory.json"}
    seen = set()
    for entry in entries:
        plan = entry["plan"]
        payload = entry["payloadId"]
        if payload in seen:
            raise BuildJobError("duplicate article occurrence")
        seen.add(payload)
        shot_name = _digest(payload.encode())
        expected_dirs.add(shot_name)
        shot = directory / shot_name
        _safe(shot)
        source_key = "source:" + entry["mediaReferenceId"]
        source = snapshot.file(source_key)
        _safe(source)
        if not source.is_file() or source.stat().st_size > MAX_STILL_PNG_BYTES:
            raise BuildJobError("article source exceeds its frozen raster budget")
        source_digest = hash_file(source)
        if (
            source_digest != snapshot.input_hashes.get(source_key)
            or "sha256:" + source_digest != plan["pin"]["rasterDigest"]
            or source.stat().st_size > MAX_STILL_PNG_BYTES
        ):
            raise BuildJobError("article source differs from frozen snapshot")
        with source.open("rb") as stream:
            raw = stream.read(MAX_STILL_PNG_BYTES + 1)
        renderer = ArticleFrameRenderer(raw, plan, output)
        start, end = (plan["recordRange"][key] for key in ("startFrame", "endFrame"))
        record = {
            "payloadId": payload,
            "eventId": entry["eventId"],
            "mediaReferenceId": entry["mediaReferenceId"],
            "pin": plan["pin"],
            "planSha256": _digest(canonical_json(plan)),
            "recordRange": plan["recordRange"],
            "frameRate": plan["frameRate"],
            "directory": shot_name,
            "frames": [],
        }
        prior = published.get("shots", []) if verify_only else []
        matches = [item for item in prior if item.get("payloadId") == payload]
        if verify_only and (
            len(matches) != 1 or len(matches[0].get("frames", [])) != end - start
        ):
            raise BuildJobError("article frame inventory range changed")
        # Keep IPC responses small even with dense highlight geometry.
        boxes = sum(len(group["boxes"]) for group in plan["input"]["groups"])
        batch_size = min(120, 80_000 // max(1, boxes))
        if batch_size < 1:
            raise BuildJobError("article sample geometry exceeds budget")
        expected_files = set()
        for first in range(start, end, batch_size):
            renew()
            last = min(first + batch_size, end)
            if time.monotonic() - started > MAX_BUILD_SECONDS:
                raise NeedsAction("article frame staging exceeded its time budget")
            if not verify_only:
                result = invoke_bridge(
                    "article-plan",
                    document,
                    dependencies,
                    article_sample=(payload, first, last),
                )
                if (
                    result.result["entry"] != entry
                    or result.document_sha256 != response.document_sha256
                    or result.dependencies_sha256 != response.dependencies_sha256
                ):
                    raise BuildJobError("article plan changed while staging")
                samples = result.result["samples"]
            for frame in range(first, last):
                if (frame - first) % 16 == 0:
                    renew()
                name = f"frame-{frame - start:06d}.png"
                expected_files.add(name)
                path = shot / name
                _safe(path)
                if verify_only:
                    size = path.stat().st_size if path.is_file() else 0
                    if (
                        not 0 < size <= MAX_STILL_PNG_BYTES
                        or total_bytes + size > MAX_BUILD_BYTES
                    ):
                        raise BuildJobError(
                            "missing article frame or byte budget exceeded"
                        )
                    digest = hash_file(path)
                    if matches[0]["frames"][frame - start] != {
                        "recordFrame": frame,
                        "sha256": digest,
                        "bytes": size,
                    }:
                        raise BuildJobError("article frame bytes or clock changed")
                else:
                    data = renderer.render(samples[frame - first])
                    size = len(data)
                    digest = _digest(data)
                    if (
                        total_bytes + size > MAX_BUILD_BYTES
                        or shutil.disk_usage(snapshot.write_root).free
                        < size + minimum_free_bytes
                    ):
                        raise NeedsAction("article frame storage budget exceeded")
                    publish_immutable_output(path, data)
                    if hash_file(path) != digest:
                        raise BuildJobError("published article frame changed")
                total_bytes += size
                if total_bytes > MAX_BUILD_BYTES or not 0 < size <= MAX_STILL_PNG_BYTES:
                    raise BuildJobError("article frame inventory exceeds byte budget")
                if time.monotonic() - started > MAX_BUILD_SECONDS:
                    raise NeedsAction("article frame staging exceeded its time budget")
                record["frames"].append(
                    {"recordFrame": frame, "sha256": digest, "bytes": size}
                )
        if {path.name for path in shot.iterdir()} != expected_files:
            raise BuildJobError("unexpected or missing article frame file")
        shots.append(record)
    expected = {
        "schemaVersion": "vera-article-frame-inventory/v1",
        "documentSha256": response.document_sha256,
        "dependenciesSha256": response.dependencies_sha256,
        "width": output[0],
        "height": output[1],
        "shots": shots,
    }
    if (
        hash_file(document) != response.document_sha256
        or hash_file(dependencies) != response.dependencies_sha256
    ):
        raise BuildJobError("article compiler inputs changed during staging")
    if verify_only:
        if index.read_bytes() != canonical_json(expected):
            raise BuildJobError("article inventory differs from frozen plan")
    else:
        publish_immutable_output(index, canonical_json(expected))
        if hash_file(index) != _digest(canonical_json(expected)):
            raise BuildJobError("published article inventory changed")
    if {path.name for path in directory.iterdir()} != expected_dirs:
        raise BuildJobError("unexpected article staging artifact")
    return index, expected


def stage_article_frames(
    snapshot: FrozenBuildSnapshot,
    dependencies: Path,
    directory: Path,
    *,
    renew: Callable[[], None],
    verify_only: bool,
    minimum_free_bytes: int = 0,
) -> Path | None:
    result = _stage_article_inventory(
        snapshot,
        dependencies,
        directory,
        renew=renew,
        verify_only=verify_only,
        minimum_free_bytes=minimum_free_bytes,
    )
    return result[0] if result is not None else None


def verify_article_delivery(
    snapshot: FrozenBuildSnapshot,
    dependencies: Path,
    directory: Path,
    *,
    renew: Callable[[], None],
) -> dict[str, Any] | None:
    """Derive a compiler binding from independently checked bytes, not from
    a supplied delivery claim or a second, unverified read of the inventory."""
    result = _stage_article_inventory(
        snapshot,
        dependencies,
        directory,
        renew=renew,
        verify_only=True,
    )
    if result is None:
        return None
    index, expected = result
    digest = _digest(canonical_json(expected))
    if hash_file(index) != digest:
        raise BuildJobError("article inventory changed after inspection")
    return {
        "inventoryHash": "sha256:" + digest,
        "baseDependenciesHash": "sha256:" + expected["dependenciesSha256"],
        "documentBytesHash": "sha256:" + expected["documentSha256"],
        "width": expected["width"],
        "height": expected["height"],
        "shots": [
            {
                **{
                    key: shot[key]
                    for key in (
                        "payloadId",
                        "eventId",
                        "mediaReferenceId",
                        "recordRange",
                        "frameRate",
                    )
                },
                **shot["pin"],
                "frameCount": len(shot["frames"]),
            }
            for shot in expected["shots"]
        ],
    }
