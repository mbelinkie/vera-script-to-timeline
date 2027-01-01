"""Bind verified public-page captures and their saved framing for one build (#319).

The trusted host re-authorizes each capture and writes ``page-captures.json`` next
to the frozen compiler inputs. Nothing here fetches a page or chooses a revision:
the handoff must name this exact script and each occurrence's exact saved identity.
"""

from __future__ import annotations

import hashlib
import os
import uuid
from collections.abc import Iterator, Mapping
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image

from .build_jobs import NeedsAction, publish_immutable_output
from .media_preparation import MediaTools
from .narration.models import identity_hash
from .native_image_motion import DEFAULT_IMAGE_MOTION, MAX_STILL_PNG_BYTES
from .page_spotlight_package import SpotlightPackageError, checked_revision
from .prep_media_inputs import read_json_object
from .prep_media_research_still import (
    MaterializedResearchStill,
    bind_research_still_descriptor,
)

Json = dict[str, Any]
HANDOFF_FILE = "page-captures.json"
_SCHEMA = "page-capture-handoff/v1"
_NONE: Json = {"mode": "none"}
_PLACEHOLDER_STATUSES = {"pending", "failed", "review_required"}
_ENTRY_KEYS = {
    "payloadId",
    "label",
    "status",
    "reason",
    "captureId",
    "revisionId",
    "rasterPath",
    "rasterDigest",
    "authoredSourceDigest",
}


def selected_page(payload: Mapping[str, Any]) -> Json | None:
    source = payload.get("source") or {}
    if source.get("kind") == "research_page_revision":
        return dict(source)
    if source.get("kind") == "capture_revision":
        return source.get("identity")
    return None


def page_occurrences(document: Json) -> list[tuple[Json, Json]]:
    """Active pinned or URL page captures with their compiler occurrence owner."""

    def visuals() -> Iterator[tuple[Json, Json]]:
        for block in document.get("activeDraft", {}).get("blocks", []):
            if block.get("resolveCut"):
                continue  # The compiler uses the accepted cut, not these visuals.
            if block["type"] == "visual_only":
                for item in (block, *block.get("additionalVisuals", [])):
                    payload = item["payload"]
                    if payload.get("pictureKind") == "capture":
                        yield (
                            payload,
                            {"kind": "visual_only_block", "blockId": block["id"]},
                        )
            elif block["type"] == "narration" and block["state"] == "active":
                sequence = block.get("primaryVisualSequence") or {}
                for slot in sequence.get("slots", []):
                    if slot["kind"] == "content":
                        yield (
                            slot["payload"],
                            {
                                "kind": "primary_slot",
                                "sequenceId": sequence["id"],
                                "slotId": slot["id"],
                            },
                        )
                for overlay in block.get("overlayEvents", []):
                    if any(
                        overlay.get(key) is not None
                        for key in ("quoteBox", "lowerThird", "table")
                    ):
                        continue
                    yield (
                        overlay["payload"],
                        {
                            "kind": "overlay_event",
                            "blockId": block["id"],
                            "overlayEventId": overlay["id"],
                        },
                    )

    return [
        (payload, owner)
        for payload, owner in visuals()
        if payload.get("pictureKind") == "capture"
        and (
            selected_page(payload) is not None
            or (payload.get("source") or {}).get("kind") == "url"
        )
    ]


def watch_page_placements(document: Json) -> dict[str, Json]:
    """The active primary placements eligible for saved watch-page preparation."""
    result: dict[str, dict[str, Any]] = {}
    for block in document.get("activeDraft", {}).get("blocks", []):
        if block.get("resolveCut"):
            continue
        if block["type"] == "visual_only":
            placements = [block, *block.get("additionalVisuals", [])]
        elif (
            block["type"] == "narration"
            and block["state"] == "active"
            and not block.get("attachedFootage")
        ):
            placements = [
                slot
                for slot in (block.get("primaryVisualSequence") or {}).get("slots", [])
                if slot["kind"] == "content"
            ]
        else:
            continue
        for placement in placements:
            payload = placement["payload"]
            if payload.get("pictureKind") == "clip" and payload.get(
                "youtubePresentation", {}
            ).get("enabled"):
                result[payload["payloadId"]] = placement
    return result


def resolve_page_motion(
    payload: Mapping[str, Any],
    raster: tuple[int, int],
    timeline: tuple[int, int],
    project_default: Json | None,
) -> tuple[str, Json]:
    """Return the measured framing and motion for the saved intent, or refuse.

    Only the standard centered zoom and a still whole picture are measured in
    Resolve. Every other saved choice stops here instead of being dropped.
    """
    where = f"Webpage visual {payload['payloadId']}"
    override = payload.get("imageMotion")
    saved = payload.get("pageFraming")
    standard = project_default or DEFAULT_IMAGE_MOTION
    if override == _NONE or saved is None:
        motion = override or standard
    else:
        start, end = saved["startPercent"], saved["endPercent"]
        if saved["target"] != {"kind": "auto"} or (start, end) not in {
            (0, 0),
            (0, 100),
        }:
            raise NeedsAction(
                f"{where}: this framing isn't measured in Resolve yet. Use Auto "
                "from 0% to 100% for the standard zoom, or turn its motion off"
            )
        motion = (override or standard) if end else _NONE
        if override is not None and motion != override:
            raise NeedsAction(
                f"{where}: its zoom and its held framing disagree. Keep one"
            )
    source_aspect, frame_aspect = raster[0] * timeline[1], raster[1] * timeline[0]
    if motion == _NONE:
        # Whole-picture framing holds the same image as a full-width crop only
        # when the page has the frame's shape.
        cropped = payload.get("framingPolicy") == "cover" or (
            override is None and saved is not None and saved["endPercent"] == 0
        )
        if cropped and source_aspect != frame_aspect:
            raise NeedsAction(
                f"{where}: holding a cropped page still isn't measured in Resolve "
                "yet. Turn its motion off with whole-picture framing"
            )
        return "contain", dict(_NONE)
    if motion != DEFAULT_IMAGE_MOTION:
        raise NeedsAction(
            f"{where}: this zoom isn't measured in Resolve yet. Use the standard "
            "zoom or None"
        )
    if source_aspect > frame_aspect:
        raise NeedsAction(
            f"{where}: the picture is wider than the video, so zooming would cut "
            "off its sides. Turn its motion off to show the whole picture"
        )
    return "cover", dict(DEFAULT_IMAGE_MOTION)


def read_frozen_page_raster(entry: Json, project_root: Path) -> bytes:
    path = Path(entry["rasterPath"])
    if (
        not path.is_absolute()
        or ".." in path.parts
        or not path.is_relative_to(project_root)
        or any(part.is_symlink() for part in (path, *path.parents))
    ):
        raise ValueError("A webpage capture is outside the project folder")
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(fd, "rb") as stream:
            raw = stream.read(MAX_STILL_PNG_BYTES + 1)
    except OSError as error:
        raise NeedsAction(
            f"The saved webpage capture for {entry['payloadId']} is missing; "
            "prepare the page captures again"
        ) from error
    if (
        len(raw) > MAX_STILL_PNG_BYTES
        or "sha256:" + hashlib.sha256(raw).hexdigest() != entry["rasterDigest"]
    ):
        raise ValueError("A saved webpage capture changed on disk")
    return raw


def _entries(handoff: Json, document: Json) -> dict[str, Json]:
    if (
        set(handoff)
        != {"schemaVersion", "projectId", "documentId", "contentHash", "captures"}
        or handoff["schemaVersion"] != _SCHEMA
        or not isinstance(handoff["captures"], list)
    ):
        raise ValueError(f"{HANDOFF_FILE} is not a page capture handoff")
    if (handoff["projectId"], handoff["documentId"], handoff["contentHash"]) != (
        document["projectId"],
        document["id"],
        document["liveContentHash"],
    ):
        raise NeedsAction(
            "The script changed after its webpage captures were prepared; "
            "prepare the page captures again"
        )
    entries: dict[str, Json] = {}
    for entry in handoff["captures"]:
        if (
            not isinstance(entry, dict)
            or set(entry) - {"spotlight"} != _ENTRY_KEYS
            or entry["payloadId"] in entries
        ):
            raise ValueError(f"{HANDOFF_FILE} has an invalid capture entry")
        entries[entry["payloadId"]] = entry
    return entries


def _placeholder(payload: Json, entry: Json) -> None:
    payload.update(
        pictureKind="intentional_placeholder",
        source={
            "kind": "intentional_placeholder",
            "text": f"Webpage {entry['label']}: {entry['reason'] or 'Unavailable'}",
        },
        audioPolicy="mute",
    )
    if "sourceUsage" in payload:
        payload["sourceUsage"] = None
    for key in ("selectedSourceRange", "imageMotion"):
        payload.pop(key, None)


def _bind(
    payload: Json,
    owner: Json,
    entry: Json,
    dependencies: Json,
    media_paths: Json,
    media_root: Path,
    tools: MediaTools,
    raster_root: Path,
) -> tuple[int, int]:
    raw = read_frozen_page_raster(entry, raster_root)
    digest = entry["rasterDigest"]
    path = media_root / "Page Captures" / f"{digest.removeprefix('sha256:')}.png"
    if any(part.is_symlink() for part in (path, *path.parents)):
        raise ValueError("The Page Captures folder can't use links")
    publish_immutable_output(path, raw)
    with Image.open(BytesIO(raw), formats=["PNG"]) as image:
        size = image.size
    page = selected_page(payload)
    # Per occurrence and exact identity, so two revisions with the same bytes
    # never share one source, and a recapture never reuses an earlier one.
    reference_id = str(
        uuid.uuid5(
            uuid.UUID(payload["payloadId"]),
            identity_hash([entry["captureId"], entry["revisionId"], digest, page]),
        )
    )
    descriptor = bind_research_still_descriptor(
        {
            "payloadId": payload["payloadId"],
            "owner": owner,
            "mediaReferenceId": reference_id,
        },
        MaterializedResearchStill(
            snapshot={"itemId": entry["captureId"], "itemVersion": 1},
            original_path=path,
            source_path=path,
            original_hash=digest,
            source_hash=digest,
            source_mime_type="image/png",
            width=size[0],
            height=size[1],
        ),
        tools=tools,
        frame_rate=dependencies["timeline"]["frameRate"],
    )
    if page is not None:
        descriptor["selectedPage"] = page
    rows = dependencies["occurrenceResolutions"]
    rows[:] = [row for row in rows if row["payloadId"] != payload["payloadId"]]
    rows.append(descriptor)
    media_paths[f"source:{reference_id}"] = str(path)
    return size


def _bind_spotlight(payload: Json, spotlight: Any, dependencies: Json) -> None:
    """Freeze the exact page version and look behind this page's saved word cues."""
    where = f"Webpage visual {payload['payloadId']}"
    if not payload.get("pageCues"):
        if spotlight is not None:
            raise ValueError(f"{where} was prepared with highlights it does not have")
        return
    if not isinstance(spotlight, dict) or set(spotlight) != {"revision", "appearance"}:
        raise NeedsAction(
            f"{where}: its highlights aren't prepared; prepare the page captures again"
        )
    try:
        checked_revision(spotlight["revision"], payload["source"])
    except (SpotlightPackageError, KeyError, TypeError) as error:
        raise ValueError(f"{where}: {error}") from error
    dependencies.setdefault("pageSpotlights", []).append(
        {"payloadId": payload["payloadId"], **spotlight}
    )


def prepare_page_captures(
    document: Json,
    dependencies: Json,
    media_paths: Json,
    media_root: Path,
    handoff_path: Path | None,
    *,
    tools: MediaTools,
) -> list[Json]:
    """Project page captures into the build-only script and compiler inputs.

    Returns one report row per occurrence. The authored script file is untouched;
    the caller must rehash the projected document.
    """
    return bind_page_captures(
        document,
        dependencies,
        media_paths,
        media_root,
        read_json_object(handoff_path) if handoff_path is not None else None,
        raster_root=media_root.parent,
        tools=tools,
    )


def frozen_page_occurrences(document: Json) -> list[tuple[Json, Json]]:
    if not document.get("activeDraft", {}).get("blocks"):
        return []
    return [
        (payload, owner)
        for payload, owner in page_occurrences(document)
        if (
            payload["source"]["kind"] == "research_page_revision"
            and payload.get("pageCues")
        )
        or (
            payload.get("articlePresentation") is not None
            and selected_page(payload) is not None
        )
    ]


def bind_page_captures(
    document: Json,
    dependencies: Json,
    media_paths: Json,
    media_root: Path,
    handoff: Json | None,
    *,
    raster_root: Path,
    tools: MediaTools,
    spotlight_payload_id: str | None = None,
) -> list[Json]:
    occurrences = (
        [
            (payload, owner)
            for payload, owner in frozen_page_occurrences(document)
            if payload["payloadId"] == spotlight_payload_id
        ]
        if spotlight_payload_id is not None
        else page_occurrences(document)
    )
    # Keep the verified delivery and descriptor for the PDF/picture-strip route.
    delivered = {
        item["payloadId"] for item in dependencies.get("ordinaryPdfDeliveries", [])
    }
    if handoff is None:
        entries: dict[str, Json] = {}
    else:
        entries = _entries(handoff, document)
        expected = {payload["payloadId"] for payload, _ in occurrences}
        if not (expected - delivered <= entries.keys() <= expected):
            raise ValueError(f"{HANDOFF_FILE} doesn't match the script's page visuals")
    bound = {
        row["payloadId"]: row
        for row in dependencies["occurrenceResolutions"]
        if row.get("selectedPage") is not None
    }
    timeline = dependencies["timeline"]
    default = dependencies["authoringDefaults"].get("imageMotionDefault")
    report: list[Json] = []
    for payload, owner in occurrences:
        payload_id, page = payload["payloadId"], selected_page(payload)
        if payload_id in delivered:
            if payload.get("articlePresentation") is not None:
                raise ValueError("Article capture cannot use ordinary PDF delivery")
            continue
        entry = entries.get(payload_id)
        if entry is None:
            # A host may already have bound this exact saved selection itself.
            if page is None or bound.get(payload_id, {}).get("selectedPage") != page:
                raise NeedsAction(
                    f"Webpage visual {payload_id} needs its verified capture; "
                    "prepare the page captures first"
                )
            size = (page["width"], page["height"])
            row = {"payloadId": payload_id, "status": "reused", "reason": None}
        else:
            row = {key: entry[key] for key in ("payloadId", "status", "reason")}
            if entry["authoredSourceDigest"] != identity_hash(payload["source"]) or (
                page is not None
                and (
                    entry["status"] not in {"ready", "reused"}
                    or entry["rasterDigest"] != page["rasterDigest"]
                )
            ):
                raise ValueError(
                    f"The prepared capture for {payload_id} isn't its saved selection"
                )
            if entry["status"] in _PLACEHOLDER_STATUSES:
                _placeholder(payload, entry)
                report.append(row)
                continue
            if entry["status"] not in {"ready", "reused"}:
                raise ValueError(f"{HANDOFF_FILE} has an unknown capture status")
            size = _bind(
                payload,
                owner,
                entry,
                dependencies,
                media_paths,
                media_root,
                tools,
                raster_root,
            )
            if page is None:
                payload["source"] = {
                    "kind": "capture_revision",
                    "captureId": entry["captureId"],
                    "revisionId": entry["revisionId"],
                }
        _bind_spotlight(payload, (entry or {}).get("spotlight"), dependencies)
        if payload.get("articlePresentation") is not None:
            # The exact article renderer owns camera motion. Preserve saved
            # pageFraming/pageCues as history, but never apply legacy native zoom
            # to the build-only base raster (including unmeasured legacy crops).
            if page is None:
                raise NeedsAction(
                    f"Webpage visual {payload_id} needs its exact article capture"
                )
            payload["framingPolicy"], payload["imageMotion"] = "contain", dict(_NONE)
        else:
            payload["framingPolicy"], payload["imageMotion"] = resolve_page_motion(
                payload, size, (timeline["width"], timeline["height"]), default
            )
        report.append(row)
    return report
