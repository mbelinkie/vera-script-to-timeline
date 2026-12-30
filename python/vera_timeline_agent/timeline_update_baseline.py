"""Record the timeline an in-place update leaves, as the next baseline (#593).

What can refuse the record is tried out before the first edit, by
``rehearse_baseline``. The folder says what VERA itself put where. A clip the
update only slid keeps its earlier record at the new place, so hand work on it
still shows up as hand work the next time the timeline is read.
"""

from __future__ import annotations

import contextlib
import json
import os
from collections.abc import Collection, Mapping, Sequence
from pathlib import Path
from typing import Any

from . import timeline_update_native as native
from .row_timeline_map import make_row_timeline_map, observe_item_details
from .timeline_baseline import (
    _MAX_JSON,
    BACKUP_NAME,
    MIXED_MODE,
    RECORD_NAME,
    RECORD_SCHEMA,
    Baseline,
    baseline_evidence,
    check_chain,
    load_baseline,
)
from .workflow_v2 import _read_regular, _strict_object

ROW_MAP_NAME = "row-timeline-map.json"
# In the folder an update starts from, while that update is under way.
STARTED_NAME = "timeline-update-started.json"


def publish(path: Path, value: Any) -> None:
    """Replace a record atomically so a crash never leaves half a file."""
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("w") as stream:
        stream.write(json.dumps(value, sort_keys=True, indent=2) + "\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def _row_map(
    baseline: Baseline,
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    observed: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    saved = baseline.saved
    return make_row_timeline_map(
        manifest,
        view,
        observed,
        project_name=saved["projectName"],
        resolve_project_id=saved["resolveProjectId"],
        timeline_name=saved["timelineName"],
        timeline_id=saved["timelineId"],
        version=2,
    )


def rehearse_baseline(
    baseline: Baseline,
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    uid_by_event: Mapping[str, str],
    *,
    whole: bool,
) -> None:
    """Raise now what would stop this timeline being recorded after the update.

    Each clip is taken to be where the update will have put it. Nothing is
    written. ``whole`` is True when all of it is at the current script.
    """
    if not whole:
        check_chain(baseline)
    tracks = {track["id"]: track for track in view["tracks"]}
    observed = []
    for event in view["events"]:
        if event["id"] not in uid_by_event:
            raise ValueError("a clip of the updated timeline has no Resolve item")
        track, record = tracks[event["trackId"]], event["recordRange"]
        observed.append(
            {
                "eventId": event["id"],
                "resolveItemId": uid_by_event[event["id"]],
                "trackId": event["trackId"],
                "trackKind": track["kind"],
                "trackIndex": track["index"],
                "startFrame": record["startFrame"],
                "durationFrames": record["durationFrames"],
                "name": None,
                "mediaId": None,
                "sourceStartFrame": None,
                "sourceEndFrame": None,
            }
        )
    _row_map(baseline, manifest, view, observed)


def write_baseline(
    output: Path,
    baseline: Baseline,
    build_id: str,
    manifest: Mapping[str, Any],
    view: Mapping[str, Any],
    *,
    updated_rows: Sequence[str] | None,
    uid_by_event: Mapping[str, str],
    changed_events: Collection[str],
    items: Mapping[str, tuple[str, int, Any]],
    archive_name: str,
    swapped: bool = False,
    hand_music_ends: Mapping[str, int] | None = None,
    kept_note_markers: Sequence[Mapping[str, Any]] | None = None,
    retained_media_paths: Sequence[str] = (),
) -> None:
    """Write the folder's row map and record, then load it back.

    ``updated_rows`` is None when the whole timeline is at the current script.
    ``swapped`` says the updated rows only had pictures swapped, so nothing moved.
    ``changed_events`` are the clips the update altered or placed. Every other
    clip keeps the record it had, at its new frame. For a preserved music trim,
    record the script length and separately keep the hand-set timeline frame.
    """
    hand_music_ends = hand_music_ends or {}
    saved = baseline.saved
    earlier = {
        item["resolveItemId"]: item for row in saved["rows"] for item in row["items"]
    }
    observed = []
    for event in view["events"]:
        uid = uid_by_event.get(event["id"])
        if uid is not None and uid in earlier and event["id"] not in changed_events:
            prior = earlier[uid]
            if uid in hand_music_ends:
                duration = event["recordRange"]["durationFrames"]
                prior = {
                    **prior,
                    "durationFrames": duration,
                    "sourceEndFrame": prior["sourceEndFrame"]
                    + duration
                    - prior["durationFrames"],
                }
            observed.append(
                {
                    **prior,
                    "eventId": event["id"],
                    "startFrame": event["recordRange"]["startFrame"],
                }
            )
            continue
        if uid is None or uid not in items:
            raise ValueError("a clip of the updated timeline has no Resolve item")
        kind, index, item = items[uid]
        observed.append(
            {
                "eventId": event["id"],
                "resolveItemId": uid,
                "trackId": event["trackId"],
                "trackKind": kind,
                "trackIndex": index,
                "startFrame": item.GetStart(False),
                "durationFrames": item.GetDuration(False),
                **observe_item_details(item),
            }
        )
    publish(output / ROW_MAP_NAME, _row_map(baseline, manifest, view, observed))
    publish(
        output / RECORD_NAME,
        {
            "schemaVersion": RECORD_SCHEMA,
            "buildId": build_id,
            "previousBaseline": str(baseline.root),
            "timelineName": saved["timelineName"],
            "timelineId": saved["timelineId"],
            "archiveTimeline": archive_name,
            **({"handMusicEnds": dict(hand_music_ends)} if hand_music_ends else {}),
            **(
                {"retainedMediaPaths": list(retained_media_paths)}
                if retained_media_paths
                else {}
            ),
            **(
                {"keptNoteMarkers": list(kept_note_markers)}
                if kept_note_markers is not None
                else {}
            ),
            **(
                {"mode": "full"}
                if updated_rows is None
                else {
                    **({} if swapped else {"mode": MIXED_MODE}),
                    "updatedRows": list(updated_rows),
                }
            ),
        },
    )
    load_baseline(output)


def write_backup(
    output: Path, baseline: Baseline, before: Mapping[str, Any], archive: Any
) -> None:
    """Rebind the earlier row map to the verified copy, preserving hand edits."""
    copied = native.snapshot(archive)
    if not native.same_content(before, copied):
        raise ValueError("the backup differs from the original timeline")
    # Resolve assigns new item IDs. Each managed clip must have a unique match
    # among the copied clips, including at cuts with hand-added material.
    slots: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
    for item in copied["items"]:
        key = (item["kind"], item["track"], item["start"], item["type"])
        slots.setdefault(key, []).append(item)
    seen = {item["id"] for item in before["items"]}
    copied_ids = {item["id"] for item in copied["items"]}
    ids = {}
    for item in before["items"]:
        key = (item["kind"], item["track"], item["start"], item["type"])
        matches = slots[key]
        if len(matches) == 1:
            ids[item["id"]] = native.identity(matches[0]["id"])

    def copy_id(uid: str) -> str:
        # A row already missing from Resolve is still missing from its backup.
        if uid not in seen and uid not in copied_ids:
            return uid
        if uid not in ids:
            raise ValueError("a managed clip cannot be identified in the backup")
        return ids[uid]

    saved = {
        **baseline.saved,
        "timelineName": archive.GetName(),
        "timelineId": copied["timelineId"],
        "rows": [
            {
                **row,
                "timelineId": copied["timelineId"],
                "items": [
                    {**item, "resolveItemId": copy_id(item["resolveItemId"])}
                    for item in row["items"]
                ],
            }
            for row in baseline.saved["rows"]
        ],
    }
    output.mkdir(mode=0o700)
    publish(output / ROW_MAP_NAME, saved)
    publish(
        output / BACKUP_NAME,
        {
            "source": str(baseline.root),
            "sourceFiles": baseline_evidence(baseline),
            "handMusicEnds": {
                copy_id(uid): end for uid, end in baseline.hand_music_ends.items()
            },
        },
    )
    load_baseline(output, allow_missing_media=True)


def mark_started(
    baseline: Baseline, output: Path, fingerprint: str, setup: Mapping[str, Any]
) -> None:
    """Record the setup intent before any Resolve write, then its returned IDs."""
    publish(
        baseline.root / STARTED_NAME,
        {
            "timelineId": baseline.saved["timelineId"],
            "output": str(output),
            "before": fingerprint,
            "setup": dict(setup),
        },
    )


def clear_started(baseline: Baseline) -> None:
    """The update finished and left its own folder to start the next one from."""
    # A note that cannot be removed only refuses a rerun from the old folder.
    with contextlib.suppress(OSError):
        (baseline.root / STARTED_NAME).unlink(missing_ok=True)


def read_started(baseline: Baseline) -> dict[str, Any] | None:
    path = baseline.root / STARTED_NAME
    if not path.exists() and not path.is_symlink():
        return None
    return _strict_object(
        _read_regular(path, "unfinished update note", max_bytes=_MAX_JSON),
        "unfinished update note",
    )


def unfinished_update(baseline: Baseline, fingerprint: str) -> str | None:
    """Where an update that never finished kept its report, or None.

    Clips it had already moved would look moved by hand, and be moved again. A
    timeline that is exactly as it was before that update is safe to use.
    """
    note = read_started(baseline)
    if note is None:
        return None
    return (
        None
        if note.get("before") == fingerprint
        and note.get("timelineId") == baseline.saved["timelineId"]
        else str(note.get("output"))
    )


def discard_baseline(output: Path) -> None:
    """A folder whose baseline could not be written must not look like one."""
    for name in (ROW_MAP_NAME, RECORD_NAME):
        (output / name).unlink(missing_ok=True)
