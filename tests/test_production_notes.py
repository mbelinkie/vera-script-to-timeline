"""Production-note comments as Resolve markers, from the frozen note to the update."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from issue177_package_fixture import make_package_case
from test_issue382_build_agent import complete_dependencies, manifest
from test_update_timeline_cli import (
    DOCUMENT,
    LONGER,
    SWAP,
    V212,
    Case,
    Item,
    Media,
    _attach_music_warning_marker,
)
from test_workflow_v2 import _native_audio_fixture
from vera_timeline_agent import timeline_baseline
from vera_timeline_agent import update_timeline_cli as cli
from vera_timeline_agent.build_agent_service import (
    AgentTransportRefusal,
    _checked_frozen,
    _same_frozen_authority,
)
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_jobs import NeedsAction, UncertainResult
from vera_timeline_agent.build_submission_inputs import checked_compiler_dependencies
from vera_timeline_agent.production_notes import note_event_id, note_title
from vera_timeline_agent.v2_package import (
    BUILD_DIRECTORY,
    V2PackageError,
    verify_v2_package,
)
from vera_timeline_agent.workflow_v2 import _marker_stamp
from vera_timeline_agent.workflow_v2_cli import attest_package_v2

Json = dict[str, Any]
THREADS = [f"00000000-0000-4000-8000-0000000012{n:02d}" for n in range(9)]


def test_the_name_is_the_first_nonempty_line() -> None:
    assert note_title("\n \t\n  Fix the grade  \nWarmer") == "Fix the grade"
    assert note_title("\x85") == "Production note"  # Not blank to JavaScript.


# --- The compiler's real output through packaging and signing ------------------


def _noted_package(tmp_path: Path, notes: list[Json]) -> Any:
    """Compile the note fixture with the real Node compiler, then package it."""
    case = make_package_case(
        tmp_path, scenario="editor-note-marker", recompile_ready=True
    )
    dependencies = json.loads(case.dependencies_path.read_text())
    dependencies["productionNotes"] = notes
    case.dependencies_path.write_text(json.dumps(dependencies))
    result = invoke_bridge("compile", case.document_path, case.dependencies_path).result
    case.manifest_path.write_text(result["manifestJson"])
    case.report_path.write_text(result["reportJson"])
    return case


def _note(case_root: Path, thread: str, text: str, status: str = "attached") -> Json:
    fixture = make_package_case(case_root, scenario="editor-note-marker")
    document = json.loads(fixture.document_path.read_text())
    row = document["activeDraft"]["blocks"][0]
    word = row["tokens"][0]["id"]
    return {
        "threadId": thread,
        "note": text,
        "status": status,
        "anchor": {
            "kind": "text",
            "blockId": row["id"],
            "startTokenId": word,
            "endTokenId": word,
        },
    }


def test_notes_are_packaged_green_and_a_stale_one_only_warns(tmp_path: Path) -> None:
    text = "\n  Fix the grade\nWarmer, like scene 2 — café"
    notes = [
        _note(tmp_path / "a", THREADS[0], text),
        _note(tmp_path / "b", THREADS[1], "Its words are gone", "stale"),
    ]
    case = _noted_package(tmp_path / "case", notes)
    built = case.build()
    package = case.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((package / "delivery-view.json").read_text())
    document_id = json.loads(case.document_path.read_text())["id"]
    green = [marker for marker in view["markers"] if marker["color"] == "GREEN"]
    assert [(m["id"], m["name"], m["note"]) for m in green] == [
        (note_event_id(document_id, THREADS[0]), "Fix the grade", text)
    ]
    assert sum(marker["color"] == "YELLOW" for marker in view["markers"]) == 1
    report = json.loads((package / "build-report.json").read_text())
    assert report["status"] == "ready"
    assert [d["entity"]["id"] for d in report["diagnostics"]] == [THREADS[1]]
    assert verify_v2_package(case.project_root).marker_count == 2
    assert attest_package_v2(case.project_root, tmp_path / "attestation.json")


@pytest.mark.parametrize("damage", ["text", "unknown", "warning", "message"])
def test_a_marker_or_warning_that_is_not_the_frozen_note_is_refused(
    tmp_path: Path, damage: str
) -> None:
    from issue177_package_fixture import _refresh_document_closure

    notes = [
        _note(tmp_path / "a", THREADS[0], "Fix the grade"),
        _note(tmp_path / "b", THREADS[1], "Gone", "stale"),
    ]
    case = _noted_package(tmp_path / "case", notes)
    paths = (
        case.document_path,
        case.dependencies_path,
        case.manifest_path,
        case.report_path,
    )
    document, dependencies, built, report = (json.loads(p.read_text()) for p in paths)
    if damage == "text":
        dependencies["productionNotes"][0]["note"] = "Something else"
    elif damage == "unknown":
        del dependencies["productionNotes"][0]
    elif damage == "warning":
        report["diagnostics"], report["recoveryActions"] = [], []
        report["summary"].update(diagnosticCount=0, recoveryActionCount=0)
    else:
        report["diagnostics"][0]["message"] = "Nothing is wrong."
    _refresh_document_closure(document, dependencies, built, report)
    for path, value in zip(paths, (document, dependencies, built, report), strict=True):
        path.write_text(json.dumps(value))
    with pytest.raises(V2PackageError, match="production note"):
        case.build()


# --- The agent's frozen inputs -------------------------------------------------


def _with_notes(value: Json, notes: list[Json]) -> Json:
    raw = json.dumps(notes, separators=(",", ":"), ensure_ascii=False)
    digest = "sha256:" + hashlib.sha256(raw.encode()).hexdigest()
    return {**value, "productionNotesJson": raw, "productionNotesDigest": digest}


def test_only_the_submission_decides_which_notes_the_compiler_gets() -> None:
    value = manifest()
    raw = complete_dependencies(value)
    plain = checked_compiler_dependencies(raw, value, {})
    note = {
        "threadId": THREADS[0],
        "note": "Fix the grade",
        "status": "attached",
        "anchor": {"kind": "block", "blockId": THREADS[1]},
    }
    noted = _with_notes(value, [note])
    assert json.loads(checked_compiler_dependencies(raw, noted, {})) == {
        **json.loads(plain),
        "productionNotes": [note],
    }
    # Supplied metadata cannot add notes the submission does not have.
    assert (
        checked_compiler_dependencies({**raw, "productionNotes": [note]}, value, {})
        == plain
    )


def test_the_agent_checks_the_notes_it_receives() -> None:
    value = manifest()
    project, job = value["projectId"], value["jobId"]
    noted = _with_notes(value, [])
    assert _checked_frozen(value, project, job) == value
    assert _checked_frozen(noted, project, job) == noted
    for damaged in (
        {**noted, "productionNotesJson": "[{}]"},
        {k: v for k, v in noted.items() if k != "productionNotesDigest"},
        {k: v for k, v in noted.items() if k != "productionNotesJson"},
    ):
        with pytest.raises(AgentTransportRefusal, match="digest mismatch"):
            _checked_frozen(damaged, project, job)
    assert not _same_frozen_authority(noted, value)
    assert _same_frozen_authority(value, dict(value))


# --- Writing to a new timeline -------------------------------------------------


def _view_marker(thread: str, frame: int, text: str) -> Json:
    event = {
        "eventId": note_event_id(DOCUMENT, thread),
        "kind": "script_marker",
        "trackId": "markers",
        "trackRole": "marker",
        "provenance": {"documentId": DOCUMENT, "blockId": None, "sourceId": None},
        "recordRange": {"startFrame": frame, "endFrame": frame + 1},
        "marker": {"supportingItemId": thread, "text": text},
    }
    return {
        "id": event["eventId"],
        "frame": frame,
        "color": "GREEN",
        "name": note_title(text),
        "note": text,
        "provenance": event,
    }


def test_a_build_writes_name_note_colour_and_its_own_stamp() -> None:
    adapter, _item, view = _native_audio_fixture(-18)
    adapter.place_event(view["events"][0])
    marker = _view_marker(THREADS[0], 5, "Fix the grade\nWarmer")
    adapter.add_v2_marker(marker)
    written = adapter.timeline.markers[5]
    assert (written["color"], written["name"], written["note"]) == (
        "Green",
        "Fix the grade",
        "Fix the grade\nWarmer",
    )
    stamp = json.loads(adapter.timeline.GetMarkerCustomData(5))
    assert stamp["productionNote"] is True and stamp["v2EventId"] == marker["id"]
    assert adapter.verify(view) == ()
    other = {"id": "x", "provenance": {"eventId": "x", "kind": "script_marker"}}
    assert set(json.loads(_marker_stamp(other))) == {"v2EventId", "v2EventSha256"}


# --- Updating a finished timeline ----------------------------------------------

HAND = {"color": "Red", "name": "Ask Sam", "note": "", "duration": 1, "customData": ""}


class Noted:
    """The update case of #104, with production notes in both builds."""

    def __init__(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        old: dict[int, tuple[int, str]],
        new: dict[int, tuple[int, str]] | None,
        changed: dict[str, tuple[str, int]] | None = None,
        **options: Any,
    ) -> None:
        self.case = case = Case(tmp_path, monkeypatch, changed or {}, **options)
        self.monkeypatch, self.tmp_path = monkeypatch, tmp_path
        self.attach(case.package.manifest, case.package.view, old)
        for marker in case.package.view["markers"]:
            case.timeline.AddMarker(
                marker["frame"],
                "Green",
                marker["name"],
                marker["note"],
                1,
                _marker_stamp(marker),
            )
        self.script(new)

    @staticmethod
    def attach(
        manifest: Json, view: Json, notes: dict[int, tuple[int, str]] | None
    ) -> None:
        manifest["tracks"] = [t for t in manifest["tracks"] if t["id"] != "markers"]
        manifest["tracks"].append({"id": "markers"})
        for number, (frame, text) in (notes or {}).items():
            marker = _view_marker(THREADS[number], frame, text)
            view["markers"].append(marker)
            manifest["events"].append(marker["provenance"])

    def script(self, notes: dict[int, tuple[int, str]] | None) -> None:
        """Set the current script's notes; none at all means the inputs do not say."""
        self.attach(self.case.manifest, self.case.view, notes)
        prepare = Case.prepare.__get__(self.case)

        def with_dependencies(options: Any, timings: Any) -> Any:
            current = prepare(options, timings)
            folder = current.root / "Builds" / current.manifest["buildId"]
            known: Json = {} if notes is None else {"productionNotes": []}
            (folder / "compiler-dependencies.json").write_text(json.dumps(known))
            return current

        self.monkeypatch.setattr(self.case, "prepare", with_dependencies)

    def again(self, build: str, notes: dict[int, tuple[int, str]]) -> None:
        """The next update, from the last folder that is a baseline."""
        case = self.case
        if (case.output / "row-timeline-map.json").exists():
            case.baseline = case.output
        case.output = self.tmp_path / build
        case.manifest = copy.deepcopy(case.manifest)
        case.view = copy.deepcopy(case.view)
        case.manifest["buildId"] = build
        case.manifest["events"] = [
            e for e in case.manifest["events"] if e["kind"] != "script_marker"
        ]
        case.view["markers"] = []
        self.script(notes)

    @property
    def names(self) -> dict[int, str]:
        markers = self.case.timeline.markers
        return {frame: markers[frame]["name"] for frame in sorted(markers)}


def test_notes_alone_are_updated_and_running_again_never_doubles_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(
        tmp_path,
        monkeypatch,
        {0: (3, "Old wording"), 1: (12, "Leave me"), 2: (20, "Words are gone")},
        {0: (3, "New wording\nmore"), 1: (12, "Leave me"), 3: (25, "Brand new")},
    )
    noted.case.timeline.markers[7] = dict(HAND)
    report = noted.case.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"]
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["production-notes"]
    assert report["noteChanges"] == [
        "Added: “Brand new”",
        "Changed: “New wording”",
        "Removed: “Words are gone”",
    ]
    after = {3: "New wording", 7: "Ask Sam", 12: "Leave me", 25: "Brand new"}
    assert noted.names == after
    assert noted.case.timeline.markers[7] == HAND
    assert noted.case.resolve.reopens == 1 and not noted.case.project.imported
    assert any("Removed: “Words are gone”" in line for line in noted.case.said)
    baseline = timeline_baseline.load_baseline(noted.case.output)
    assert [m["name"] for m in baseline.view["markers"]] == [
        "New wording",
        "Leave me",
        "Brand new",
    ]

    noted.again(
        "build-3",
        {0: (3, "New wording\nmore"), 1: (12, "Leave me"), 3: (25, "Brand new")},
    )
    assert noted.case.run("safe")["status"] == "unchanged"
    assert noted.names == after

    noted.again("build-4", {})
    assert noted.case.run("safe")["status"] == "updated"
    assert noted.names == {7: "Ask Sam"}


def test_a_note_goes_beside_a_hand_marker_and_never_onto_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {}, {0: (29, "Last frame"), 1: (7, "Seven")})
    for frame in (7, 29):
        noted.case.timeline.markers[frame] = dict(HAND)
    assert noted.case.run("safe")["status"] == "updated"
    assert noted.names == {7: "Ask Sam", 8: "Seven", 28: "Last frame", 29: "Ask Sam"}
    # It is found by its stamp, not its frame, so the next run leaves it there.
    noted.again("build-3", {0: (29, "Last frame"), 1: (7, "Seven again")})
    assert noted.case.run("safe")["status"] == "updated"
    assert noted.names == {
        7: "Ask Sam",
        8: "Seven again",
        28: "Last frame",
        29: "Ask Sam",
    }


def test_the_editors_own_changes_to_a_note_marker_are_kept_or_asked_about(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = {0: (3, "Grade"), 1: (12, "Logo"), 2: (20, "Music")}
    noted = Noted(tmp_path, monkeypatch, old, {**old, 0: (3, "Grade it warmer")})
    markers = noted.case.timeline.markers
    markers[3]["note"] = "Grade - half done"
    markers[15] = {**markers.pop(12), "name": "Logo (Sam has it)"}  # Moved, reworded.
    del markers[20]  # Done, so deleted.
    before = copy.deepcopy(markers)
    report = noted.case.run("safe")
    assert report["status"] == "unchanged" and markers == before
    assert "You changed “Grade it warmer” in Resolve" in noted.case.said[0]

    noted.case.output = tmp_path / "named"
    report = noted.case.run(["Production notes"])
    assert report["status"] == "updated"
    assert noted.names == {3: "Grade it warmer", 15: "Logo (Sam has it)"}
    archive = noted.case.project.timelines[1]
    assert archive.markers[3]["note"] == "Grade - half done"


def test_a_shifted_or_lengthened_note_keeps_its_place_when_the_text_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {0: (3, "Old")}, {0: (3, "New")})
    markers = noted.case.timeline.markers
    markers[15] = {**markers.pop(3), "duration": 10}
    assert noted.case.run("safe")["status"] == "updated"
    assert noted.names == {15: "New"} and markers[15]["duration"] == 10


def test_a_second_copy_of_a_note_marker_is_never_removed_unasked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {0: (12, "Grade")}, {0: (12, "Grade")})
    markers = noted.case.timeline.markers
    markers[2] = {**markers[12], "name": "My copy"}
    assert noted.case.run("safe")["status"] == "unchanged"
    assert noted.names == {2: "My copy", 12: "Grade"}
    noted.case.output = tmp_path / "named"
    # Typed at the prompt, which splits an answer on spaces.
    monkeypatch.setattr("sys.stdin.isatty", lambda: True, raising=False)
    monkeypatch.setattr("builtins.input", lambda _: "notes")
    case = noted.case
    report = cli.update_once(
        cli.UpdateOptions(case.baseline, case.script, case.output),
        cli._ask,
        emit=lambda _: None,
        resolve_factory=lambda: case.resolve,
        prepare=case.prepare,
    )
    assert report["noteChanges"] == ["Removed a second copy: “My copy”"]
    assert noted.names == {12: "Grade"}


def test_unreadable_markers_refuse_before_anything_is_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {}, {0: (3, "Grade")})
    monkeypatch.setattr(noted.case.timeline, "GetMarkers", lambda: None)
    with pytest.raises(NeedsAction, match="did not return this timeline's markers"):
        noted.case.run("safe")
    assert len(noted.case.project.timelines) == 1


def test_a_length_change_without_note_data_still_remembers_the_notes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = {0: (3, "Done"), 1: (22, "Keep")}
    noted = Noted(tmp_path, monkeypatch, old, None, LONGER, version=V212)
    del noted.case.timeline.markers[3]  # Done, so deleted.
    report = noted.case.run("safe")
    assert report["status"] == "updated" and noted.names == {22: "Keep"}
    assert not report["baselineComplete"]
    noted.again("build-3", {0: (3, "Done"), 1: (26, "Keep")})
    report = noted.case.run("safe")
    assert report["status"] == "updated" and noted.names == {26: "Keep"}


def test_a_length_change_keeps_the_distance_of_a_marker_moved_by_hand(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(
        tmp_path,
        monkeypatch,
        {0: (22, "Grade")},
        {0: (26, "Grade")},
        LONGER,
        version=V212,
    )
    markers = noted.case.timeline.markers
    markers[25] = markers.pop(22)
    assert noted.case.run("safe")["status"] == "updated"
    assert noted.names == {29: "Grade"}


def test_inputs_that_say_nothing_about_notes_leave_every_marker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {0: (3, "Grade")}, None, SWAP)
    before = copy.deepcopy(noted.case.timeline.markers)
    report = noted.case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2"]
    assert noted.case.timeline.markers == before
    assert any("do not say which notes" in gap for gap in report["notUpdated"])


def test_a_picture_swap_and_notes_can_be_chosen_apart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {0: (3, "Old")}, {0: (3, "New")}, SWAP)
    report = noted.case.run(["2"])
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2"]
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["production-notes"]
    assert noted.names == {3: "Old"}
    noted.again("build-3", {0: (3, "New")})
    report = noted.case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["production-notes"]
    assert noted.names == {3: "New"} and report["baselineComplete"]


def test_notes_wait_when_the_timing_changes_and_cannot_be_applied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {0: (22, "Grade")}, {0: (26, "Grade")}, LONGER)
    report = noted.case.run("safe")
    assert report["status"] == "unchanged" and noted.names == {22: "Grade"}
    assert any("timing changed" in gap for gap in report["notUpdated"])


def test_a_length_change_takes_the_notes_along(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = {0: (3, "Stay"), 1: (22, "Move"), 2: (26, "Gone"), 4: (28, "Deleted")}
    new = {0: (3, "Stay"), 1: (26, "Move"), 3: (31, "New"), 4: (32, "Deleted")}
    noted = Noted(tmp_path, monkeypatch, old, new, LONGER, version=V212)
    # The script's own marker moves onto the frame the removed note still holds.
    case = noted.case
    warning = _attach_music_warning_marker(
        case.package.manifest, case.package.view, 22 + 1, "Music ends"
    )
    _attach_music_warning_marker(case.manifest, case.view, 26, "Music ends")
    case.timeline.AddMarker(
        23, "Yellow", "Music warning", "Music ends", 1, _marker_stamp(warning)
    )
    case.timeline.markers[22].update(note="Move, half done", color="Pink")
    # The hand marker follows its row and takes priority on its new frame.
    case.timeline.markers[27] = dict(HAND)
    del case.timeline.markers[28]
    report = case.run("safe")
    assert report["status"] == "updated", report
    assert noted.names == {
        3: "Stay",
        26: "Music warning",
        27: "Move",
        31: "Ask Sam",
        32: "New",
    }
    assert case.timeline.markers[31] == HAND
    moved = case.timeline.markers[27]
    assert (moved["note"], moved["color"]) == ("Move, half done", "Pink")
    assert "Removed: “Gone”" in report["noteChanges"]
    assert "Production note. Removed: “Gone”" in case.said


def test_a_note_never_makes_its_row_look_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(
        tmp_path, monkeypatch, {0: (12, "Old")}, {0: (14, "New")}, version=V212
    )
    noted.case.timeline.tracks["video", 2] = [Item("mine", 12, 4, Media("b-roll"))]
    report = noted.case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["production-notes"]
    assert report["rowsRefused"] == [] and noted.names == {14: "New"}


@pytest.mark.parametrize("version", [(21, 1, 1, 10), V212])
def test_a_marker_resolve_does_not_write_stops_the_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, version: tuple[int, ...]
) -> None:
    length = LONGER if version == V212 else {}
    noted = Noted(tmp_path, monkeypatch, {}, {0: (3, "Grade")}, length, version=version)
    monkeypatch.setattr(noted.case.timeline, "AddMarker", lambda *_: True)
    with pytest.raises(UncertainResult, match="note markers did not read back"):
        noted.case.run("safe")
    assert noted.case.read("update-report.json")["status"] == "uncertain"


def test_a_marker_added_while_the_plan_is_shown_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    noted = Noted(tmp_path, monkeypatch, {}, {0: (3, "Grade")})

    def choose(_plans: Any) -> str:
        noted.case.timeline.markers[3] = dict(HAND)
        return "safe"

    case = noted.case
    with pytest.raises(NeedsAction, match="changed while the plan was shown"):
        cli.update_once(
            cli.UpdateOptions(case.baseline, case.script, case.output),
            choose,
            emit=lambda _: None,
            resolve_factory=lambda: case.resolve,
            prepare=case.prepare,
        )
