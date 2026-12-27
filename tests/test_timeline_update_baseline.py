"""#593: the folder a partial update leaves, read back as the next baseline."""

from __future__ import annotations

import copy
import json
import os
import stat
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import test_update_timeline_cli
from test_update_timeline_cli import (
    LONGER,
    V212,
    Case,
    _build,
    _hand_clip,
    _transition,
)
from vera_timeline_agent import (
    timeline_baseline,
    timeline_update,
    timeline_update_baseline,
    timeline_update_native,
    update_timeline_cli,
)
from vera_timeline_agent.build_jobs import NeedsAction, UncertainResult
from vera_timeline_agent.observe_timeline_cli import observe_current
from vera_timeline_agent.timeline_mixed import project_mixed
from vera_timeline_agent.timeline_update_baseline import (
    STARTED_NAME,
    discard_baseline,
    write_baseline,
)
from vera_timeline_agent.timeline_update_native import NativeUpdateError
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


def _where(case: Case) -> list[tuple[str, int, int]]:
    return sorted(
        (item.uid, item.start, item.duration)
        for members in case.timeline.tracks.values()
        for item in members
    )


def test_after_a_half_finished_update_its_moves_are_not_taken_for_his(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Row 3 had moved when it stopped; a rerun moved it a second time."""
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    untouched = copy.deepcopy(case.timeline.tracks)
    case.clip("row-2").resize_ok = False
    with pytest.raises(UncertainResult):
        case.run("safe")
    case.clip("row-2").resize_ok = True
    left = _where(case)
    case.output = tmp_path / "again"
    with pytest.raises(NeedsAction, match="stopped partway"):
        case.run("safe")
    assert _where(case) == left and len(case.project.timelines) == 2

    # Once Resolve holds what it held before that update, it can run.
    case.timeline.tracks = untouched
    case.timeline.length = 30
    case.output = tmp_path / "restored"
    assert case.run("safe")["status"] == "updated"
    assert not (case.baseline / STARTED_NAME).exists()


@pytest.mark.parametrize("restore_original", [True, False])
def test_discarded_setup_recovers_only_with_restored_original_after_edit(
    restore_original: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    untouched = copy.deepcopy(case.timeline.tracks)
    case.clip("row-2").resize_ok = False
    with pytest.raises(UncertainResult):
        case.run("safe")
    case.project.timelines = [case.timeline]
    case.project.root.children.clear()
    case.project.SetCurrentTimeline(case.timeline)
    if restore_original:
        case.timeline.tracks = untouched
        case.timeline.length = 30
    case.output = tmp_path / "restored"
    if restore_original:
        assert case.run("safe")["status"] == "updated"
    else:
        with pytest.raises(NeedsAction, match="stopped partway"):
            case.run("safe")
        assert len(case.project.timelines) == 1


@pytest.mark.parametrize("change", ["length", "swap", "late"])
def test_a_stopped_update_gives_the_same_way_back_everywhere(
    change: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The report called the archive the way back, which VERA cannot update."""
    changed = SWAP if change == "swap" else LONGER
    case = Case(tmp_path, monkeypatch, changed, version=V212)
    if change == "late":  # Every edit is made, new clip markers included.

        def fail(*_: Any) -> None:
            raise NativeUpdateError("Resolve went away")

        monkeypatch.setattr(timeline_update_native, "save_close_reopen", fail)
    elif change == "length":
        case.clip("row-2").resize_ok = False
    else:
        case.clip("row-2").finalize_ok = False
    with pytest.raises(UncertainResult) as stopped:
        case.run("safe")
    report = case.said[-1]
    case.output = tmp_path / "again"
    with pytest.raises(NeedsAction, match="stopped partway") as rerun:
        case.run("safe")
    steps = "close it in Resolve without saving, open it again and run the update"
    for message in (str(stopped.value), report, str(rerun.value)):
        assert steps in message
        assert timeline_update.AFTER_A_STOP in message
        # Not proven with Live Save on (#2148), so no message may promise it.
        assert "may not undo that update: Live Save may already have kept" in message
        assert "way back" not in message and "o not run" not in message


def test_publish_flushes_file_before_replace_and_directory_after(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "journal.json"
    events: list[str] = []
    fsync, replace = os.fsync, os.replace

    def sync(fd: int) -> None:
        events.append("directory" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file")
        fsync(fd)

    def move(source: Any, destination: Any) -> None:
        events.append("replace")
        replace(source, destination)

    monkeypatch.setattr(os, "fsync", sync)
    monkeypatch.setattr(os, "replace", move)
    timeline_update_baseline.publish(path, {"saved": True})
    assert events == ["file", "replace", "directory"]
    assert json.loads(path.read_text()) == {"saved": True}


def test_nothing_is_edited_when_the_start_cannot_be_recorded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    before = _where(case)

    def full(*_: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(update_timeline_cli, "mark_started", full, raising=False)
    with pytest.raises(UncertainResult, match="VERA did not edit any clip"):
        case.run("safe")
    assert _where(case) == before
    assert case.resolve.saves == 0
    assert case.project.timelines == [case.timeline]
    assert not case.project.root.children and not case.project.imported


def _built_with(
    monkeypatch: pytest.MonkeyPatch, change: Callable[[str, Any], None]
) -> None:
    """Let ``change`` finish each clip of both builds before they are used."""

    def build(name: str, *args: Any, **options: Any) -> Any:
        built = _build(name, *args, **options)
        for event in built[2]["events"]:
            change(name, event)
        return built

    monkeypatch.setattr(test_update_timeline_cli, "_build", build)


def _assert_swapped_and_recorded(case: Case, tmp_path: Path) -> None:
    """Row 2 is swapped, and its folder starts a further update."""
    report = case.run(["2"])
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2"]
    assert not any("baseline" in gap for gap in report["notUpdated"])
    assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    after = timeline_baseline.load_baseline(case.output)
    seen = observe_current(case.resolve, after.saved, after.view)
    assert seen["differenceCount"] == 0
    assert not (case.baseline / STARTED_NAME).exists()
    case.baseline, case.output = case.output, tmp_path / "next"
    case.manifest = {**case.manifest, "buildId": "build-3"}
    assert not case.run("safe")["rowsUpdated"]  # Nothing is swapped twice.


SWAP = {"row-2": ("new-picture", 10)}


@pytest.mark.parametrize("version", [(21, 1, 1, 10), V212])
def test_a_swap_beside_a_quote_from_the_same_research_is_recorded(
    version: tuple[int, ...], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Resolve was edited, and then the new baseline was refused."""

    def quote(_: str, event: Any) -> None:
        if event["v2Event"]["provenance"]["blockId"] != "row-1":
            event["v2Event"]["quoteBox"] = {"researchSourceId": "study"}

    _built_with(monkeypatch, quote)
    case = Case(tmp_path, monkeypatch, SWAP, version=version)
    _assert_swapped_and_recorded(case, tmp_path)


def test_a_swap_under_music_whose_end_moves_with_a_row_left_out_is_recorded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The bed starts on row 1, which is left out, and ends inside row 3."""

    def end_inside_row_three(build: str, event: Any) -> None:
        if event["kind"] != "music":
            return
        end = 25 if build == "build-1" else 27
        event["recordRange"]["durationFrames"] = end
        event["sourceRange"]["durationFrames"] = end
        event["v2Event"]["recordRange"]["endFrame"] = end
        event["v2Event"]["sourceRange"]["endFrame"] = end
        event["v2Event"]["music"]["requestedEndFrame"] = end

    _built_with(monkeypatch, end_inside_row_three)
    case = Case(tmp_path, monkeypatch, SWAP, bed="theme")
    _assert_swapped_and_recorded(case, tmp_path)
    assert case.timeline.tracks["audio", 5][0].duration == 25


def test_a_swap_is_recorded_when_the_script_reorders_rows_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    order = ("row-1", "row-3", "row-2")
    case = Case(tmp_path, monkeypatch, {"row-1": ("new-picture", 10)}, order=order)
    report = case.run(["1"])
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-1"]
    assert len(report["rowsRefused"]) == 2 and not report["notUpdated"]
    after = timeline_baseline.load_baseline(case.output)
    seen = observe_current(case.resolve, after.saved, after.view)
    assert seen["differenceCount"] == 0
    # The timeline still has the earlier order, so the baseline says so too.
    assert [b["id"] for b in after.document["activeDraft"]["blocks"]] == ROWS


def test_a_row_that_could_not_be_recorded_is_refused_before_any_edit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    before = _where(case)
    monkeypatch.setattr(timeline_baseline, "_MAX_CHAIN", 0)
    report = case.run("safe")
    assert report["status"] == "unchanged"
    refused = {row["rowId"]: row["reason"] for row in report["rowsRefused"]}
    assert refused.keys() == {"row-2", "row-3"}
    assert all("chain of timeline updates" in why for why in refused.values())
    assert "chain of timeline updates" in case.said[0]  # Shown in the plan.
    with pytest.raises(NeedsAction, match="cannot be updated"):
        case.output = tmp_path / "named"
        case.run(["2"])
    assert _where(case) == before and len(case.project.timelines) == 1
    assert case.clip("row-2").media.name == "clip-row-2"  # type: ignore[union-attr]


def test_a_length_change_that_could_not_be_recorded_is_refused_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    before = _where(case)

    def refuse(*_: Any, **__: Any) -> None:
        raise ValueError("no such record")

    monkeypatch.setattr(timeline_update_baseline, "make_row_timeline_map", refuse)
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert "row-2" in {row["rowId"] for row in report["rowsRefused"]}
    assert all("no such record" in row["reason"] for row in report["rowsRefused"])
    assert _where(case) == before and len(case.project.timelines) == 1


def test_a_swap_keeps_a_transitions_clip_on_the_side_left_out() -> None:
    """Rows 2 and 3 both change; only row 2 is swapped."""

    def build(name: str, pictures: dict[str, tuple[str, int]]) -> Any:
        _, manifest, view = _build(name, pictures, transitions=[_transition()])
        for event in manifest["events"]:
            event["eventId"] += f"-{name}"
        for event in view["events"]:
            event["id"] += f"-{name}"
        for plan in manifest["transitions"]:
            for clip in ("outgoingEventId", "incomingEventId"):
                plan[clip] += f"-{name}"
        return manifest, view

    old, old_view = build("one", {row: (row, 10) for row in ROWS})
    new, new_view = build("two", {row: (f"new-{row}", 10) for row in ROWS})
    manifest, _ = timeline_baseline.compose(old, old_view, new, new_view, ["row-2"])
    there = {event["eventId"] for event in manifest["events"]}
    (plan,) = manifest["transitions"]
    assert {plan["outgoingEventId"], plan["incomingEventId"]} <= there


def test_the_recovery_a_refused_rerun_names_works(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Closing without saving goes back to the save made before the first edit."""
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    saved: list[Any] = []

    def save() -> bool:
        saved.append(copy.deepcopy(case.timeline.tracks))
        return True

    monkeypatch.setattr(case.resolve, "SaveProject", save)
    case.clip("row-2").resize_ok = False
    with pytest.raises(UncertainResult):
        case.run("safe")
    case.output = tmp_path / "again"
    with pytest.raises(NeedsAction, match="close it in Resolve without saving"):
        case.run("safe")
    assert len(saved) == 1  # VERA did not save after its edits.
    case.timeline.tracks, case.timeline.length = saved[0], 30
    case.clip("row-2").resize_ok = True
    case.output = tmp_path / "recovered"
    assert case.run("safe")["status"] == "updated"


def test_modules_an_update_shares_with_a_review_import_on_their_own() -> None:
    """They once imported each other in a circle, so nothing could start."""
    names = [
        "observe_timeline_cli",
        "review_narration",
        "review_target_rules",
        "row_order",
        "timeline_baseline",
        "timeline_mixed",
        "timeline_rows",
        "timeline_update_baseline",
        "update_timeline_cli",
    ]
    running = [
        subprocess.Popen(
            [sys.executable, "-c", f"import vera_timeline_agent.{name}"],
            stderr=subprocess.PIPE,
            text=True,
        )
        for name in names
    ]
    failed = {
        name: errors
        for name, process in zip(names, running, strict=True)
        if (errors := process.communicate()[1]) or process.returncode
    }
    assert not failed
