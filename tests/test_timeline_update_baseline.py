"""#593: the folder a partial update leaves, read back as the next baseline."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from test_update_timeline_cli import V212, Case, _hand_clip
from vera_timeline_agent import timeline_baseline
from vera_timeline_agent.observe_timeline_cli import observe_current
from vera_timeline_agent.timeline_mixed import project_mixed
from vera_timeline_agent.timeline_update_baseline import (
    discard_baseline,
    write_baseline,
)
from vera_timeline_agent.update_timeline_cli import UpdateOptions
from vera_timeline_agent.workflow_v2 import _stamp

ROWS = ["row-1", "row-2", "row-3"]


def _partly_updated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Case:
    """Rows 1 and 3 change length in the script; only row 1 has been applied."""
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    case = Case(tmp_path, monkeypatch, changed, version=V212)
    options = UpdateOptions(case.baseline, case.script, case.output)
    current = case.prepare(options, None)
    earlier = timeline_baseline.load_baseline(case.baseline)
    manifest, view = project_mixed(
        earlier.manifest,
        earlier.view,
        current.manifest,
        current.view,
        ["row-1"],
        ROWS,
    )
    case.clip("row-1").duration = 14
    for row in ("row-2", "row-3"):
        case.clip(row).start += 4
    case.clip("row-2").duration = 7  # He trimmed this one.
    items = {
        item.uid: (kind, index, item)
        for (kind, index), members in case.timeline.tracks.items()
        for item in members
    }
    for event in view["events"]:  # The update gives a moved clip a new marker.
        item = case.clip(event["v2Event"]["provenance"]["blockId"])
        item.markers[0]["customData"] = _stamp(event)
    write_baseline(
        case.output,
        earlier,
        current.manifest["buildId"],
        manifest,
        view,
        updated_rows=["row-1"],
        uid_by_event={e["id"]: f"native-{e['id']}" for e in view["events"]},
        changed_events={"event-row-1"},
        items=items,
        archive_name="T archive",
    )
    return case


def test_a_partial_update_reads_back_as_what_the_timeline_holds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _partly_updated(tmp_path, monkeypatch)
    _hand_clip(case, "his", 2, 3)
    saved = timeline_baseline.load_baseline(case.output)
    places = [
        (event["recordRange"]["startFrame"], event["recordRange"]["durationFrames"])
        for event in saved.view["events"]
    ]
    assert places == [(0, 14), (14, 10), (24, 10)]
    seen = observe_current(case.resolve, saved.saved, saved.view)
    work = {
        item["resolveItemId"]: item["status"]
        for row in seen["rows"]
        for item in row["items"]
        if item["status"] != ["unchanged"]
    }
    # His trim is still his: the record says what VERA put there.
    assert work.keys() == {"native-event-row-2", "his"}
    assert saved.earlier is not None and saved.package is not None


@pytest.mark.parametrize(
    "change",
    [{"updatedRows": ["row-3"]}, {"updatedRows": []}, {"mode": "partly"}],
)
def test_a_changed_record_is_refused(
    change: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _partly_updated(tmp_path, monkeypatch)
    path = case.output / "timeline-update.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), **change}))
    with pytest.raises(ValueError, match=r"record|differs|row"):
        timeline_baseline.load_baseline(case.output)


def test_a_discarded_folder_is_no_baseline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _partly_updated(tmp_path, monkeypatch)
    discard_baseline(case.output)
    with pytest.raises(ValueError, match="no row-timeline-map"):
        timeline_baseline.load_baseline(case.output)
