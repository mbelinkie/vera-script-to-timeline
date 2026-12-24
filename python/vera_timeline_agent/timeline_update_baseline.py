"""Record the timeline an in-place update leaves, as the next baseline (#593).

The folder says what VERA itself put where. A clip the update only slid keeps
its earlier record at the new place, so hand work on it still shows up as hand
work the next time the timeline is read.
"""

from __future__ import annotations

import json
import os
from collections.abc import Collection, Mapping, Sequence
from pathlib import Path
from typing import Any

from .row_timeline_map import make_row_timeline_map, observe_item_details
from .timeline_baseline import (
    MIXED_MODE,
    RECORD_NAME,
    RECORD_SCHEMA,
    Baseline,
    load_baseline,
)

ROW_MAP_NAME = "row-timeline-map.json"


def publish(path: Path, value: Any) -> None:
    """Replace a record atomically so a crash never leaves half a file."""
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, sort_keys=True, indent=2) + "\n")
    os.replace(temporary, path)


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
) -> None:
    """Write the folder's row map and record, then load it back.

    ``updated_rows`` is None when the whole timeline is at the current script.
    ``changed_events`` are the clips the update altered or placed. Every other
    clip keeps the record it had, at its new frame.
    """
    saved = baseline.saved
    earlier = {
        item["resolveItemId"]: item for row in saved["rows"] for item in row["items"]
    }
    observed = []
    for event in view["events"]:
        uid = uid_by_event.get(event["id"])
        if uid is not None and uid in earlier and event["id"] not in changed_events:
            observed.append(
                {
                    **earlier[uid],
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
    row_map = make_row_timeline_map(
        manifest,
        view,
        observed,
        project_name=saved["projectName"],
        resolve_project_id=saved["resolveProjectId"],
        timeline_name=saved["timelineName"],
        timeline_id=saved["timelineId"],
        version=2,
    )
    publish(output / ROW_MAP_NAME, row_map)
    publish(
        output / RECORD_NAME,
        {
            "schemaVersion": RECORD_SCHEMA,
            "buildId": build_id,
            "previousBaseline": str(baseline.root),
            "timelineName": saved["timelineName"],
            "timelineId": saved["timelineId"],
            "archiveTimeline": archive_name,
            **(
                {"mode": "full"}
                if updated_rows is None
                else {"mode": MIXED_MODE, "updatedRows": list(updated_rows)}
            ),
        },
    )
    load_baseline(output)


def discard_baseline(output: Path) -> None:
    """A folder whose baseline could not be written must not look like one."""
    for name in (ROW_MAP_NAME, RECORD_NAME):
        (output / name).unlink(missing_ok=True)
