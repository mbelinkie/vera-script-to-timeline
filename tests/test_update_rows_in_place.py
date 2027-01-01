"""#593: add, remove, move and slide rows of a finished timeline, on a fake Resolve.

The scenario tests run the approved review examples (TL#1403) through the whole
update command. The fake encodes what VERA assumes about Resolve; nothing here
is a native result.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from test_timeline_rows import A, B, C, D, _script
from test_update_timeline_cli import (
    DOCUMENT,
    ROWS,
    V212,
    Case,
    Item,
    Media,
    Project,
    Resolve,
    Timeline,
    _hand_clip,
    _places,
)
from vera_timeline_agent import timeline_baseline
from vera_timeline_agent import timeline_update as planning
from vera_timeline_agent import timeline_update_native as native
from vera_timeline_agent import update_timeline_cli as cli
from vera_timeline_agent.build_jobs import NeedsAction, UncertainResult
from vera_timeline_agent.build_timeline_once import exclusive_resolve_build
from vera_timeline_agent.observe_timeline_cli import observe_current
from vera_timeline_agent.row_timeline_map import (
    make_row_timeline_map,
    observe_item_details,
)
from vera_timeline_agent.timeline_mixed import row_extents
from vera_timeline_agent.timeline_rows import row_changes, with_own_spans
from vera_timeline_agent.workflow_v2 import _MARKER_COLORS, _marker_stamp, _stamp

SCENARIOS = Path(__file__).parent / "data" / "review_scenarios"


@pytest.fixture(autouse=True)
def enable_unverified_row_updates(
    monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest
) -> None:
    if getattr(request, "param", True):
        monkeypatch.setattr(planning, "ALLOW_ROW_STRUCTURE_CHANGES", True)


class RowMedia(Media):
    """An imported Media Pool item: its own entry, and usable as a still."""

    def GetUniqueId(self) -> str:
        return f"pool-import-{self.name}"

    def GetClipProperty(self, key: str) -> Any:
        return "24" if key == "FPS" else self.path if key == "File Path" else None

    def SetMarkInOut(self, _first: int, _last: int, kind: str) -> bool:
        return kind == "video"

    def ClearMarkInOut(self, kind: str) -> bool:
        return kind == "video"


class RowItem(Item):
    def SetProperties(self, values: dict[str, Any]) -> bool:
        self.properties.update(values)
        return True

    def SelectTakeByIndex(self, index: int) -> bool:
        super().SelectTakeByIndex(index)
        self.media = copy.copy(self.takes[index - 1]["mediaPoolItem"])
        return True


class RowTimeline(Timeline):
    """Records the calls that change it; the end follows the last clip."""

    def __init__(self, *args: Any) -> None:
        super().__init__(*args)
        self.calls: list[tuple[str, int]] = []
        self.track_names: dict[tuple[str, int], str] = {}

    def GetTrackName(self, kind: str, index: int) -> str:
        return self.track_names.get((kind, index), "")

    def MoveItems(
        self, items: list[Item], position: dict[str, float], linked: bool = True
    ) -> bool:
        self.calls.append(("move", len(items)))
        return super().MoveItems(items, position, linked)

    def DeleteClips(self, items: list[Item], ripple: bool) -> bool:
        self.calls.append(("delete", len(items)))
        done = super().DeleteClips(items, ripple)
        self.length = max(
            (i.GetEnd() for members in self.tracks.values() for i in members),
            default=0,
        )
        return done


class RowProject(Project):
    place_ok = True

    def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
        assert self.current is not None
        if not self.place_ok:
            return []
        info = infos[0]
        kind = {1: "video", 2: "audio"}[info["mediaType"]]
        start, length = info["recordFrame"], info["endFrame"] - info["startFrame"]
        track = self.current.tracks[kind, info["trackIndex"]]
        assert not any(i.start < start + length and start < i.GetEnd() for i in track)
        name = info["mediaPoolItem"].name
        item = RowItem(
            f"new-{kind}-{info['trackIndex']}-{name}-{start}",
            start,
            length,
            Media(name),
        )
        item.source_start = info["startFrame"]
        item.timeline = self.current
        track.append(item)
        return [item]

    def ImportMedia(self, paths: list[str]) -> list[Media]:
        self.imported.extend(paths)
        new: list[Media] = [RowMedia(Path(path).stem) for path in paths]
        for item, path in zip(new, paths, strict=True):
            item.path = path
        self.handles = [*getattr(self, "handles", []), *new]
        self.folder.clips.extend(new)
        return new


class RowResolve(Resolve):
    SCALE_FIT = 2
    COMPOSITE_NORMAL = 0


def _as_built(view: dict[str, Any], manifest: dict[str, Any]) -> dict[str, Any]:
    """Give a scenario's view the fields a real delivery view has."""
    view = copy.deepcopy(view)
    view["timeline"]["frameRate"] = {"numerator": 24, "denominator": 1}
    for source in view["sources"]:
        source["kind"] = "still" if source["kind"] == "image" else source["kind"]
    events = {event["eventId"]: event for event in manifest["events"]}
    view["markers"] = [
        {
            "id": marker["id"],
            "frame": marker["frame"],
            "color": "BLUE",
            "name": "Section",
            "note": marker["text"],
            "provenance": events[marker["id"]],
        }
        for marker in view["markers"]
    ]
    return view


class Finished(Case):
    """A finished timeline built from two compiled scripts, not from ``_build``."""

    def __init__(  # pylint: disable=super-init-not-called
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        baseline: tuple[Any, Any, Any],
        current: tuple[Any, Any, Any],
    ) -> None:
        document, manifest, view = baseline
        self.document, self.manifest, self.view = current
        self.old_view = view
        self.project = RowProject()
        length = view["timeline"]["durationFrames"]
        self.timeline = RowTimeline(self.project, "T", "t-uid", length)
        self.project.timelines.append(self.timeline)
        self.project.current = self.timeline
        slots = {t["id"]: (t["kind"], t["index"]) for t in view["tracks"]}
        for slot in slots.values():
            self.timeline.tracks.setdefault(slot, [])
        self.timeline.track_names.update(
            {slots[track["id"]]: track.get("name", "") for track in view["tracks"]}
        )
        paths = {source["id"]: source["path"] for source in view["sources"]}
        observed = []
        for event in view["events"]:
            record = event["recordRange"]
            item = RowItem(
                f"native-{event['id']}",
                record["startFrame"],
                record["durationFrames"],
                Media(Path(paths[event["sourceId"]]).stem),
                _stamp(event),
            )
            item.source_start = (event.get("sourceRange") or {}).get("startFrame", 0)
            item.handle = 10_000
            item.timeline = self.timeline
            slot = slots[event["trackId"]]
            self.timeline.tracks[slot].append(item)
            observed.append(
                {
                    "eventId": event["id"],
                    "resolveItemId": item.uid,
                    "trackId": event["trackId"],
                    "trackKind": slot[0],
                    "trackIndex": slot[1],
                    "startFrame": item.start,
                    "durationFrames": item.duration,
                    **observe_item_details(item),
                }
            )
        for marker in view["markers"]:
            self.timeline.AddMarker(
                marker["frame"],
                _MARKER_COLORS[marker["color"]],
                marker["name"],
                marker["note"],
                1,
                _marker_stamp(marker),
            )
        self.resolve = RowResolve(self.project)
        self.resolve.version = [*V212, ""]
        self.baseline = tmp_path / "baseline"
        build = manifest["buildId"]
        (self.baseline / "Builds" / build).mkdir(parents=True)
        (self.baseline / "Builds" / build / "script-document.json").write_text(
            json.dumps(document)
        )
        saved = make_row_timeline_map(
            manifest,
            view,
            observed,
            project_name="P",
            resolve_project_id="p-uid",
            timeline_name="T",
            timeline_id="t-uid",
            version=2,
        )
        (self.baseline / "row-timeline-map.json").write_text(json.dumps(saved))
        self.output = tmp_path / "update"
        self.script = tmp_path / "script.json"
        self.script.write_text(json.dumps(self.document))
        self.package = SimpleNamespace(
            root=self.baseline,
            manifest=manifest,
            view=view,
            attestation={"timelineName": "T", "buildId": build},
        )
        self.packages = {self.baseline: self.package}
        monkeypatch.setattr(
            timeline_baseline,
            "_load_readback_package",
            lambda root, *, allow_missing_media=False: self.packages[root],
        )
        monkeypatch.setattr(
            cli,
            "exclusive_resolve_build",
            lambda: exclusive_resolve_build(tmp_path / "resolve.lock"),
        )

    def prepare(self, options: cli.UpdateOptions, _timings: Any) -> Any:
        root, build = options.output / "package", self.manifest["buildId"]
        script = root / "Builds" / build / "script-document.json"
        for path in [script, *(root / s["path"] for s in self.view["sources"])]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"picture")
        script.write_text(json.dumps(self.document))
        current = SimpleNamespace(
            root=root,
            manifest=self.manifest,
            view=self.view,
            attestation={"timelineName": "new name", "buildId": build},
        )
        self.packages[options.output] = current
        return current

    def item(self, event: str) -> Item:
        return next(
            item
            for members in self.timeline.tracks.values()
            for item in members
            if item.uid == f"native-{event}"
        )

    def again(self, output: Path) -> None:
        """Run the next update from the folder the last one left."""
        self.baseline, self.output = self.output, output
        self.manifest = {**self.manifest, "buildId": f"{self.manifest['buildId']}-b"}


def _scenario(name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Finished:
    base = json.loads((SCENARIOS / name / "outbound.json").read_text())
    views = json.loads((SCENARIOS / name / "outbound.delivery.json").read_text())
    old, new = base["baselineManifest"], base["currentManifest"]
    return Finished(
        tmp_path,
        monkeypatch,
        (base["baselineDocument"], old, _as_built(views["baselineView"], old)),
        (base["currentDocument"], new, _as_built(views["currentView"], new)),
    )


def _holds(timeline: Timeline, view: dict[str, Any]) -> None:
    """The timeline holds exactly the clips and markers this view describes."""
    slots = {track["id"]: (track["kind"], track["index"]) for track in view["tracks"]}
    names = {source["id"]: Path(source["path"]).stem for source in view["sources"]}
    wanted = sorted(
        (
            *slots[event["trackId"]],
            event["recordRange"]["startFrame"],
            event["recordRange"]["durationFrames"],
            names[event["sourceId"]],
        )
        for event in view["events"]
    )
    held = sorted(
        (*slot, item.start, item.duration, item.media.name)
        for slot, members in timeline.tracks.items()
        for item in members
        if item.media is not None
    )
    assert held == wanted
    assert {frame: marker["note"] for frame, marker in timeline.markers.items()} == {
        marker["frame"]: marker["note"] for marker in view["markers"]
    }


@pytest.mark.parametrize("name", ["C04", "C05", "C06", "C07", "O05"])
def test_an_approved_row_change_is_carried_out_in_place(
    name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A row added (C04, O05), rows removed (C05), a passage moved (C06, C07)."""
    case = _scenario(name, tmp_path, monkeypatch)
    before = {i.uid for members in case.timeline.tracks.values() for i in members}
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"], case.said
    assert report["baselineComplete"], report
    _holds(case.timeline, case.view)
    _holds(case.project.timelines[1], case.old_view)  # The archive came first.
    after = {i.uid for members in case.timeline.tracks.values() for i in members}
    kept = {f"native-{e['id']}" for e in case.view["events"]} & before
    assert kept <= after  # Every clip that stays is the same Resolve clip.
    saved = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, saved.saved, saved.view)["differenceCount"] == 0
    )
    # Running the same script again finds nothing left to do.
    case.again(tmp_path / "second")
    assert case.run("safe")["status"] == "unchanged"
    assert case.said[0] == "The script change does not affect any row of this timeline."


def test_a_later_row_with_hand_work_slides_and_never_blocks_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _scenario("C05", tmp_path, monkeypatch)
    row = [
        e["id"]
        for e in case.old_view["events"]
        if e["v2Event"]["provenance"]["blockId"] == "r16"
    ]
    trimmed, voice = (case.item(event) for event in row)
    trimmed.duration -= 40
    trimmed.color, trimmed.nodes = "Orange", 4
    gone = next(
        e["id"]
        for e in case.old_view["events"]
        if e["v2Event"]["provenance"]["blockId"] == "r18"
    )
    for members in case.timeline.tracks.values():
        members[:] = [item for item in members if item.uid != f"native-{gone}"]
    was = trimmed.start, voice.start
    overlay = _hand_clip(case, "b-roll", trimmed.start + 10, 20, track=4)
    report = case.run("safe")
    assert report["status"] == "updated", case.said
    assert (was[0] - trimmed.start, was[1] - voice.start) == (900, 900)
    assert overlay.start == trimmed.start + 10
    assert (trimmed.duration, trimmed.color, trimmed.nodes) == (260, "Orange", 4)
    # The next baseline still knows which work is his.
    saved = timeline_baseline.load_baseline(case.output)
    seen = observe_current(case.resolve, saved.saved, saved.view)
    changed = {
        item.get("eventId", item["resolveItemId"]): item["status"]
        for found in seen["rows"]
        for item in found["items"]
        if item["status"] != ["unchanged"]
    }
    assert changed.keys() == {row[0], gone, "b-roll"}
    assert changed[gone] == ["removed"] and changed["b-roll"] == ["added"]


def test_one_row_change_is_applied_while_another_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CR-O removes r11-r13 and also adds a clip inside r5, which is refused."""
    case = _scenario("CR-O", tmp_path, monkeypatch)
    report = case.run("safe")
    assert report["status"] == "updated", case.said
    assert {"r11", "r12", "r13"} <= {row["rowId"] for row in report["rowsUpdated"]}
    refused = {row["rowId"]: row["reason"] for row in report["rowsRefused"]}
    assert "adds or removes clips inside this row" in refused["r5"]
    assert "Refused" in case.said[0] and "Row 5" in case.said[0]
    assert not report["baselineComplete"]
    # The next update still sees r5 waiting, and none of the removed rows.
    case.again(tmp_path / "second")
    report = case.run("safe")
    assert "r5" in {row["rowId"] for row in report["rowsRefused"]}
    assert "Removed row" not in case.said[0]


# Smaller cases, on three ten-frame rows.


def _finished(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    old: list[tuple[str, str, int]],
    new: list[tuple[str, str, int]],
    **headings: Any,
) -> Finished:
    return Finished(
        tmp_path,
        monkeypatch,
        _script("build-1", old, sections=headings.get("before")),
        _script("build-2", new, sections=headings.get("after")),
    )


def _calls(case: Case) -> list[tuple[str, int]]:
    assert isinstance(case.timeline, RowTimeline)
    return case.timeline.calls


def _names(case: Case) -> list[tuple[str, int]]:
    items = sorted(case.timeline.tracks["video", 1], key=lambda item: item.start)
    return [(item.media.name, item.start) for item in items if item.media]


@pytest.mark.parametrize("enable_unverified_row_updates", [False], indirect=True)
@pytest.mark.parametrize(
    ("old", "new", "blocked"),
    [
        ([A, B, C], [A, D, B, ("c", "c", 14)], "d"),
        ([A, D, B, C], [A, B, ("c", "c", 14)], "d"),
        ([A, B, D, C], [D, A, B, ("c", "c", 14)], "d"),
    ],
)
def test_unverified_row_structure_is_refused_but_length_changes_still_work(
    old: list[tuple[str, str, int]],
    new: list[tuple[str, str, int]],
    blocked: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _finished(tmp_path, monkeypatch, old, new)
    before = native.snapshot(case.timeline)
    with pytest.raises(NeedsAction, match="tested in real Resolve"):
        case.run([blocked])
    assert native.snapshot(case.timeline) == before
    assert not _calls(case) and not case.project.imported
    assert case.resolve.saves == 0 and len(case.project.timelines) == 1
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["c"]
    assert [name for name, _ in _names(case)] == [name for _, name, _ in old]
    assert case.item("event-c").duration == 14


def test_an_added_row_alone_leaves_the_other_changes_for_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    longer = ("c", "c", 16)
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, D, B, longer])
    report = case.run(["d"])
    assert _names(case) == [("a", 0), ("d", 10), ("b", 20), ("c", 30)]
    assert case.item("event-c").duration == 10
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["d"]
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["c"]
    case.again(tmp_path / "second")
    assert case.run("safe")["baselineComplete"]
    _holds(case.timeline, case.view)


def test_a_removed_row_is_named_by_its_old_number_and_the_plan_warns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, C])
    report = case.run(["was2"])
    assert "to name it, use was2" in case.said[0]
    assert "The archive copy keeps them" in case.said[0]
    assert "Also moves: Row 2 “About c” (moves 10 frames earlier)" in case.said[0]
    assert report["status"] == "updated"
    assert _names(case) == [("a", 0), ("c", 10)]
    assert len(case.project.timelines[1].tracks["video", 1]) == 3


def test_a_moved_passage_must_be_chosen_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = ("e", "e", 10)
    f = ("f", "f", 10)
    case = _finished(tmp_path, monkeypatch, [A, B, C, D, e, f], [A, D, e, f, B, C])
    with pytest.raises(NeedsAction, match="moved as one passage"):
        case.run(["b"])
    assert len(case.project.timelines) == 1
    case.output = tmp_path / "whole"
    assert case.run(["b", "c"])["status"] == "updated"
    _holds(case.timeline, case.view)
    # Two clips step aside, three move up, two come back.
    assert _calls(case) == [("move", 2), ("move", 3), ("move", 2)]


def test_a_row_resolve_changed_too_is_not_removed_or_moved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number, new in enumerate(([A, C, D], [A, C, D, B])):
        folder = tmp_path / str(number)
        case = _finished(folder, monkeypatch, [A, B, C, D], new)
        _hand_clip(case, "his", 12, 4)
        report = case.run("safe")
        assert report["status"] == "unchanged" and len(case.project.timelines) == 1
        assert [row["reason"] for row in report["rowsRefused"]] == [
            "Resolve changed this row too. Review Resolve changes first."
        ]
        assert not _calls(case)


def test_a_clip_he_laid_across_the_cut_refuses_only_the_row_that_opens_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, D, B, ("e", "e", 10), C])
    _hand_clip(case, "across", 8, 4)
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["e"]
    refused = {row["rowId"]: row["reason"] for row in report["rowsRefused"]}
    assert refused.keys() == {"d"} and "different amounts" in refused["d"]
    assert _names(case) == [("a", 0), ("b", 10), ("e", 20), ("c", 30)]


def test_rows_that_only_work_together_can_be_named_together(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review finding on #990: +4 and -4 frames leave the later rows in place."""
    new = [("a", "a", 14), ("b", "b", 6), C, D]
    heading = {"c": "two"}
    case = _finished(
        tmp_path, monkeypatch, [A, B, C, D], new, before=heading, after=heading
    )
    # He moved c's picture up over a, so c and a may only travel together.
    raised = case.item("event-c")
    case.timeline.tracks["video", 1].remove(raised)
    case.timeline.tracks["video", 2] = [raised]
    raised.start = 0
    with pytest.raises(NeedsAction, match="moves by a different amount"):
        case.run(["a"])
    case.output = tmp_path / "both"
    report = case.run(["a", "b"])
    assert report["status"] == "updated" and not report["rowsRefused"]
    assert _names(case) == [("a", 0), ("b", 14), ("d", 30)]
    assert raised.start == 0 and case.timeline.markers.keys() == {20}


def test_safe_rows_that_get_in_each_others_way_leave_only_one_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    new = [("a", "a", 14), B, ("c", "c", 14), D]
    case = _finished(tmp_path, monkeypatch, [A, B, C, D], new)
    # His clip over b slides 4 with it, and 4 more would reach the next one.
    real = planning.settle_safe

    def crowded(plans: Any, evaluate: Any) -> Any:
        def judged(chosen: frozenset[str]) -> Any:
            result = evaluate(chosen)
            if {"a", "c"} <= chosen:
                result.blockers.append("they collide")
            return result

        return real(plans, judged)

    monkeypatch.setattr(planning, "settle_safe", crowded)
    report = case.run("safe")
    assert "All safe rows leaves these out" in case.said[0]
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["a"]
    waiting = {row["rowId"]: row["reason"] for row in report["rowsOutOfSync"]}
    assert waiting.keys() == {"c"} and "they collide" in waiting["c"]


@pytest.mark.parametrize(
    ("chosen", "frames"),
    [(["d"], {"one": 0, "two": 20}), (["c"], {"one": 0, "two": 10})],
)
def test_headings_follow_the_row_they_open(
    chosen: list[str],
    frames: dict[str, int],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headings = {"before": {"a": "one", "b": "two"}, "after": {"a": "one", "b": "two"}}
    new = [A, D, B, ("c", "c", 14)]
    case = _finished(tmp_path, monkeypatch, [A, B, C], new, **headings)
    assert case.run(chosen)["status"] == "updated"
    assert {m["note"]: f for f, m in case.timeline.markers.items()} == frames


def test_reordering_a_passage_keeps_its_heading_personal_marker_and_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = {row: (row, row, 48) for row in "abcde"}
    headings = {"a": "Opening", "c": "Middle"}
    case = _finished(
        tmp_path,
        monkeypatch,
        [rows[row] for row in "abcde"],
        [rows[row] for row in "adebc"],
        before=headings,
        after=headings,
    )
    case.timeline.AddMarker(151, "Red", "Personal", "On row D", 1, "")
    uids = {row: case.item(f"event-{row}").uid for row in rows}
    before = copy.deepcopy(case.timeline.markers)

    report = case.run("safe")

    assert report["status"] == "updated"
    assert _names(case) == [(row, frame * 48) for frame, row in enumerate("adebc")]
    assert {m["note"]: f for f, m in case.timeline.markers.items()} == {
        "Opening": 0,
        "On row D": 55,
        "Middle": 192,
    }
    assert case.timeline.markers[55] == before[151]
    assert {row: case.item(f"event-{row}").uid for row in rows} == uids
    assert report["baselineComplete"]
    assert not report["notUpdated"]
    assert case.project.timelines[1].markers == before
    assert case.resolve.reopens == 1


def test_a_new_row_that_does_not_arrive_is_uncertain_and_leaves_no_baseline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, D, B, C])
    case.project.place_ok = False  # type: ignore[attr-defined]
    with pytest.raises(UncertainResult, match="archive copy is"):
        case.run("safe")
    assert not (case.output / "row-timeline-map.json").exists()
    assert case.read("update-report.json")["status"] == "uncertain"


def test_a_removed_clip_that_comes_back_after_reopen_is_uncertain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, B])
    last = case.item("event-c")
    reopen = case.resolve.LoadProject

    def undo(name: str) -> Project:
        case.timeline.tracks["video", 1].append(last)
        return reopen(name)

    case.resolve.LoadProject = undo  # type: ignore[assignment]
    with pytest.raises(UncertainResult):
        case.run("safe")
    assert not (case.output / "timeline-update.json").exists()


def test_choosing_only_a_swap_records_a_usable_baseline_beside_a_length_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review finding on #990: the swap's record used the wrong positions."""
    case = Case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14), "row-2": ("new-picture", 10)},
        version=V212,
    )
    report = case.run(["2"])
    assert report["status"] == "updated" and not report["notUpdated"]
    saved = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, saved.saved, saved.view)["differenceCount"] == 0
    )
    assert _places(case) == [(0, 10), (10, 10), (20, 10)] and len(ROWS) == 3


# Found by running random scripts through the whole update.


def _with_bed(
    script: tuple[Any, Any, Any], first: str, last: str
) -> tuple[Any, Any, Any]:
    """Lay one music bed from the start of ``first`` to the end of ``last``."""
    _, manifest, view = script
    spans = {
        event["provenance"]["blockId"]: event["recordRange"]
        for event in manifest["events"]
        if event["kind"] == "primary_visual"
    }
    start, end = spans[first]["startFrame"], spans[last]["endFrame"]
    event = {
        "eventId": "bed",
        "kind": "music",
        "trackId": "m",
        "provenance": {
            "documentId": DOCUMENT,
            "blockId": first,
            "sourceId": "src-song",
            "deliveredSourceHash": "sha256:song",
        },
        "recordRange": {"startFrame": start, "endFrame": end},
        "sourceRange": {"startFrame": 0, "endFrame": end - start},
        "music": {
            "spanId": "span",
            "startRowId": first,
            "endRowId": last,
            "gainDb": -12,
            "requestedEndFrame": end,
        },
    }
    manifest["events"].append(event)
    manifest["tracks"].append({"id": "m"})
    view["tracks"].append({"id": "m", "kind": "audio", "index": 5, "name": "Music"})
    view["sources"].append(
        {
            "id": "src-song",
            "kind": "audio",
            "path": "Media/Narration/song.wav",
            "contentHash": "sha256:song",
        }
    )
    view["events"].append(
        {
            "id": "bed",
            "sourceId": "src-song",
            "kind": "music",
            "trackId": "m",
            "trackKind": "audio",
            "recordRange": {"startFrame": start, "durationFrames": end - start},
            "sourceRange": {"startFrame": 0, "durationFrames": end - start},
            "v2Event": event,
        }
    )
    return script


def test_a_music_bed_follows_a_row_removed_from_under_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Finished(
        tmp_path,
        monkeypatch,
        _with_bed(_script("build-1", [A, B, C, D]), "a", "c"),
        _with_bed(_script("build-2", [A, C, D]), "a", "c"),
    )
    _hand_clip(case, "his", 32, 4)  # Near the bed's row, not on the removed one.
    report = case.run(["was2"])
    assert report["status"] == "updated" and report["baselineComplete"]
    bed = case.item("bed")
    assert (bed.start, bed.duration) == (0, 20)


def test_a_row_that_music_starts_on_is_not_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Finished(
        tmp_path,
        monkeypatch,
        _with_bed(_script("build-1", [A, B, C, D]), "b", "c"),
        _with_bed(_script("build-2", [A, C, ("d", "d", 14)]), "c", "c"),
    )
    report = case.run("safe")
    refused = {row["rowId"]: row["reason"] for row in report["rowsRefused"]}
    assert "where music starts" in refused["b"]
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["d"]
    assert case.item("bed").start == 10


def test_an_end_card_follows_the_end_when_the_last_row_goes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, B])
    card = _hand_clip(case, "card", 30, 8)
    assert case.run("safe")["status"] == "updated"
    assert card.start == 20


def test_a_shortened_last_clip_does_not_make_a_good_update_uncertain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, C])
    case.item("event-c").duration = 6
    case.timeline.length = 26  # The timeline ends with its last clip.
    assert case.run("safe")["status"] == "updated"
    assert (case.item("event-c").start, case.item("event-c").duration) == (10, 6)


def test_a_heading_with_nothing_left_to_open_loses_its_marker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(
        tmp_path,
        monkeypatch,
        [A, B, C],
        [A, C, ("d", "d", 10)],
        before={"b": "one", "c": "two"},
        after={"c": "two"},
    )
    assert case.run(["was2"])["status"] == "updated"
    assert {m["note"]: f for f, m in case.timeline.markers.items()} == {"two": 10}


def test_a_moved_row_that_lands_on_its_old_frames_is_not_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(
        tmp_path, monkeypatch, [A, B, C, D, ("e", "e", 10)], [A, C, ("e", "e", 10), D]
    )
    report = case.run(["was2", "d"])  # Removing b pulls d back to where it was.
    assert report["status"] == "updated" and report["baselineComplete"]
    _holds(case.timeline, case.view)


def test_a_script_transition_is_not_split_by_a_new_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = _script("build-1", [A, B, C])
    old[1]["transitions"] = [
        {
            "id": "t1",
            "fromRowId": "a",
            "toRowId": "b",
            "disposition": "apply",
            "outgoingEventId": "event-a",
            "incomingEventId": "event-b",
            "boundaryFrame": 10,
            "startFrame": 8,
            "endFrame": 12,
            "requestedDurationFrames": 4,
            "alignment": "center",
            "effectIdentity": {"name": "Cross Dissolve", "category": "video"},
        }
    ]
    new = _script("build-2", [A, D, B, ("e", "e", 10), C])
    case = Finished(tmp_path, monkeypatch, old, new)
    report = case.run(["e"])
    refused = {row["rowId"]: row["reason"] for row in report["rowsRefused"]}
    assert "transition sits on a cut this change opens" in refused["d"]
    assert _names(case) == [("a", 0), ("b", 10), ("e", 20), ("c", 30)]


def test_a_new_still_is_placed_the_way_a_build_places_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    new = _script("build-2", [A, D, B])
    next(s for s in new[2]["sources"] if s["id"] == "src-d")["kind"] = "still"
    case = Finished(tmp_path, monkeypatch, _script("build-1", [A, B]), new)
    assert case.run("safe")["status"] == "updated"
    still = next(i for i in case.timeline.tracks["video", 1] if i.start == 10)
    assert still.properties["Scaling"] == RowResolve.SCALE_FIT
    assert still.duration == 10


def test_a_new_row_on_a_track_the_timeline_lacks_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    new = _script("build-2", [A, D, B, ("c", "c", 14)])
    for event in new[2]["events"]:
        if event["id"] == "event-d":
            event["trackId"] = event["v2Event"]["trackId"] = "v2"
    new[1]["tracks"].append({"id": "v2"})
    new[2]["tracks"].append({"id": "v2", "kind": "video", "index": 2, "name": "V2"})
    case = Finished(tmp_path, monkeypatch, _script("build-1", [A, B, C]), new)
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["c"]
    refused = {row["rowId"]: row["reason"] for row in report["rowsRefused"]}
    assert "track the timeline does not have" in refused["d"]


@pytest.mark.parametrize(
    "when",
    ["unchanged", "before planning", "during import", "during moves", "no anchor"],
)
def test_a_new_overlay_requires_the_original_track(
    when: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = _script("build-1", [A, B, C])
    new = _script("build-2", [A, D, B, C])
    for script, row in ((old, "c"), (new, "d")):
        _, manifest, view = script
        manifest["tracks"].append({"id": "v2"})
        view["tracks"].append(
            {"id": "v2", "kind": "video", "index": 2, "name": "Overlays"}
        )
        overlay = copy.deepcopy(
            next(e for e in view["events"] if e["id"] == f"event-{row}")
        )
        overlay.update(id=f"overlay-{row}", trackId="v2", sourceId="src-a")
        overlay["v2Event"].update(
            eventId=overlay["id"], trackId="v2", kind="overlay_visual"
        )
        manifest["events"].append(overlay["v2Event"])
        view["events"].append(overlay)
    # The original overlay also remains in the new build.
    overlay = copy.deepcopy(old[2]["events"][-1])
    overlay["recordRange"]["startFrame"] += 10
    overlay["v2Event"]["recordRange"] = {"startFrame": 30, "endFrame": 40}
    new[1]["events"].append(overlay["v2Event"])
    new[2]["events"].append(overlay)
    case = Finished(tmp_path, monkeypatch, old, new)
    timeline = case.timeline
    assert isinstance(timeline, RowTimeline)
    if when == "unchanged":
        assert case.run(["d"])["status"] == "updated"
        _holds(timeline, new[2])
        return

    def displace_track() -> None:
        timeline.tracks["video", 3] = timeline.tracks.pop(("video", 2))
        timeline.track_names["video", 3] = "Original overlays"
        _hand_clip(case, "his", 0, 3)

    error: type[NeedsAction] | type[UncertainResult] = NeedsAction
    if when == "before planning":
        displace_track()
    elif when == "no anchor":
        timeline.tracks["video", 2].clear()
    elif when == "during import":
        error = UncertainResult
        import_media = case.project.ImportMedia

        def displace_on_import(paths: list[str]) -> list[Media]:
            if ("video", 3) not in timeline.tracks:
                displace_track()
            return import_media(paths)

        monkeypatch.setattr(case.project, "ImportMedia", displace_on_import)
    else:
        error = UncertainResult
        move_items = timeline.MoveItems

        def displace_on_move(*args: Any) -> bool:
            if ("video", 3) not in timeline.tracks:
                displace_track()
            return move_items(*args)

        monkeypatch.setattr(timeline, "MoveItems", displace_on_move)

    with pytest.raises(error, match=r"Overlays.*track.*confirm"):
        case.run(["d"])
    assert not any(i.uid.startswith("new-") for i in timeline.tracks["video", 2])
    if when != "during moves":
        assert not _calls(case)
    if error is NeedsAction:
        assert len(case.project.timelines) == 1


def test_a_record_written_before_rows_could_move_still_loads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#104 recorded a picture swap with no mode."""
    changed = {"row-1": ("clip-row-1", 14), "row-2": ("new-picture", 10)}
    case = Case(tmp_path, monkeypatch, changed, version=V212)
    case.run(["2"])
    path = case.output / "timeline-update.json"
    record = json.loads(path.read_text())
    new = timeline_baseline.load_baseline(case.output)
    for event in (*case.manifest["events"], *case.view["events"]):
        if "row-2" in json.dumps(event):  # The earlier format needs equal places.
            for value in (event, event.get("v2Event", {})):
                span = value.get("recordRange", {})
                if span.get("startFrame") == 14:
                    span["startFrame"] = 10
                if span.get("endFrame") == 24:
                    span["endFrame"] = 20
    del record["mode"]
    path.write_text(json.dumps(record))
    old = timeline_baseline.load_baseline(case.output)
    assert old.view["events"] == new.view["events"] and old.saved == new.saved


def test_a_clip_he_laid_under_a_bed_belongs_to_its_own_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A bed starts in a and covers c, but a clip over c is not work on a."""
    e = ("e", "e", 10)
    case = Finished(
        tmp_path,
        monkeypatch,
        _with_bed(_script("build-1", [A, B, C, D]), "a", "c"),
        _with_bed(_script("build-2", [A, B, e, C, D]), "a", "c"),
    )
    his = _hand_clip(case, "his", 22, 4)
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"]
    assert his.start == 32 and case.item("bed").duration == 40


@pytest.mark.parametrize("new", [[A, C, D], [A, ("b", "b", 14), C, D]])
def test_ambience_across_a_cut_is_never_left_with_a_hole(
    new: list[tuple[str, str, int]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def ambience(script: tuple[Any, Any, Any]) -> tuple[Any, Any, Any]:
        for event in _with_bed(script, "a", "c")[2]["events"]:
            if event["id"] == "bed":
                event["kind"] = event["v2Event"]["kind"] = "row_audio"
        return script

    changed = [*new[:-1], ("d", "d", 14)]
    case = Finished(
        tmp_path,
        monkeypatch,
        ambience(_script("build-1", [A, B, C, D])),
        ambience(_script("build-2", changed)),
    )
    # Alone, the change under the ambience is refused. With every other changed
    # row the timeline is the script's own, which says how long it plays.
    with pytest.raises(NeedsAction, match="ambience"):
        case.run(["b"])
    assert _names(case) == [("a", 0), ("b", 10), ("c", 20), ("d", 30)]
    assert (case.item("bed").start, case.item("bed").duration) == (0, 30)
    case.output = tmp_path / "both"
    report = case.run("safe")
    # The ambience belongs to row a, whose clip it is.
    assert {row["rowId"] for row in report["rowsUpdated"]} == {"a", "b", "d"}
    after = next(e for e in case.view["events"] if e["id"] == "bed")["recordRange"]
    assert case.item("bed").duration == after["durationFrames"] != 30


# Found by the December 24 review: random scripts with random hand work.


def _blade(case: Finished, event: str, at: int) -> Item:
    """Cut a clip in two, as Resolve does: the right half has its own ID and a
    copy of the left half's markers."""
    left = case.item(event)
    right = copy.copy(left)
    right.uid = f"cut-{left.uid}"
    right.markers = copy.deepcopy(left.markers)
    right.properties, right.takes = dict(left.properties), []
    right.start, right.duration = left.start + at, left.duration - at
    right.source_start = left.source_start + at
    left.handle += right.duration
    left.duration = at
    slot = next(s for s, members in case.timeline.tracks.items() if left in members)
    case.timeline.tracks[slot].append(right)
    return right


def test_a_clip_cut_in_two_by_hand_slides_whole_and_stays_his(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One blade cut anywhere used to stop every update of the timeline."""
    longer = ("a", "a", 14)
    case = _finished(tmp_path, monkeypatch, [A, B, C], [longer, B, C])
    right = _blade(case, "event-b", 4)
    right.color = "Orange"
    report = case.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"], case.said
    left = case.item("event-b")
    assert [(i.start, i.duration, i.source_start) for i in (left, right)] == [
        (14, 4, 0),
        (18, 6, 4),
    ]
    assert right.color == "Orange"
    # The next update still reads both halves, and still knows they are his.
    saved = timeline_baseline.load_baseline(case.output)
    seen = observe_current(case.resolve, saved.saved, saved.view, allow_copies=True)
    half = next(i for r in seen["rows"] for i in r["items"] if i["status"] == ["added"])
    assert (half["resolveItemId"], half["copyOf"]) == (right.uid, "event-b")
    case.again(tmp_path / "second")
    assert case.run("safe")["status"] == "unchanged"


def test_a_row_with_a_cut_clip_is_not_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [A, ("c", "c", 14)])
    _blade(case, "event-b", 4)
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["c"]
    assert "Review Resolve changes first" in report["rowsRefused"][0]["reason"]


@pytest.mark.parametrize(
    "new", [[A, C], [A, ("b", "other", 10), C]], ids=["removed", "swapped"]
)
def test_a_copy_of_a_clip_that_leaves_becomes_his_own_clip(
    new: list[tuple[str, str, int]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """He pasted b's clip over c. b then goes, but his copy must not block him."""
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    mine = copy.copy(case.item("event-b"))
    mine.uid, mine.start = "pasted", 22
    mine.markers, mine.takes = copy.deepcopy(mine.markers), []
    mine.duration = 4
    case.timeline.tracks["video", 2] = [mine]
    offset = mine.start - case.item("event-c").start
    assert case.run("safe")["status"] == "updated", case.said
    assert mine.start - case.item("event-c").start == offset
    assert mine.media is not None and mine.media.name == "b"
    case.again(tmp_path / "second")
    assert case.run("safe")["status"] == "unchanged"


def test_his_ruler_markers_stay_on_the_row_he_put_them_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [("a", "a", 14), B, D, C])
    for frame, note in ((3, "in a"), (12, "in b"), (24, "in c")):
        case.timeline.AddMarker(frame, "Red", "his", note, 2, "mine")
    before = {m["note"]: m for m in copy.deepcopy(case.timeline.markers).values()}
    assert case.run("safe")["status"] == "updated"
    assert {m["note"]: f for f, m in case.timeline.markers.items()} == {
        "in a": 3,
        "in b": 16,
        "in c": 38,
    }
    assert {m["note"]: m for m in case.timeline.markers.values()} == before
    archive = case.project.timelines[1]
    assert sorted(archive.markers) == [3, 12, 24]


@pytest.mark.parametrize("new", [[A, C], [A, ("b", "b", 5), C]])
def test_a_row_that_would_lose_his_ruler_marker_is_refused(
    new: list[tuple[str, str, int]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    changed = [*new[:-1], ("c", "c", 14)]
    case = _finished(tmp_path, monkeypatch, [A, B, C], changed)
    case.timeline.AddMarker(17, "Red", "his", "his", 1, "")
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["c"]
    assert "your own marker at frame 17" in report["rowsRefused"][0]["reason"]
    assert case.timeline.markers.keys() == {17}


def test_a_clip_he_laid_over_a_row_never_ends_up_over_the_next_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [("a", "a", 5), B, C])
    his = _hand_clip(case, "his", 5, 4)
    with pytest.raises(NeedsAction, match="too short to hold it"):
        case.run(["a"])
    assert his.start == 5 and len(case.project.timelines) == 1


def test_a_moved_passage_can_be_chosen_when_one_row_lands_where_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """c keeps its frames, so it was called a follower and the passage was stuck."""
    e = ("e", "e", 10)
    new = [B, D, C, A, e]
    case = _finished(tmp_path, monkeypatch, [A, B, C, D, e], new)
    assert row_changes(
        json.loads((case.baseline / "Builds/build-1/script-document.json").read_text()),
        case.document,
    ).moved == {"a", "c"}
    report = case.run("safe")
    assert {row["rowId"] for row in report["rowsUpdated"]} == {"a", "c"}, case.said
    _holds(case.timeline, case.view)


def test_a_refused_row_that_slid_is_reported_as_moved_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    new = [("a", "a", 14), ("b", "b", 6), C]
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    trimmed = case.item("event-b")
    trimmed.duration -= 3
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsRefused"]] == ["b"]
    assert [row["rowId"] for row in report["rowsMovedAlong"]] == ["b", "c"]
    assert (trimmed.start, trimmed.duration) == (14, 7)


def test_a_transition_left_as_it_was_is_not_reported_as_updated(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """c grows, but the script also drops the dissolve before it."""

    def dissolve(script: tuple[Any, Any, Any]) -> tuple[Any, Any, Any]:
        script[1]["transitions"] = [
            {
                "id": "t1",
                "fromRowId": "b",
                "toRowId": "c",
                "disposition": "apply",
                "outgoingEventId": "event-b",
                "incomingEventId": "event-c",
                "boundaryFrame": 20,
                "startFrame": 18,
                "endFrame": 22,
                "requestedDurationFrames": 4,
                "alignment": "center",
                "effectIdentity": {"name": "Cross Dissolve", "category": "video"},
            }
        ]
        return script

    case = Finished(
        tmp_path,
        monkeypatch,
        dissolve(_script("build-1", [A, B, C])),
        _script("build-2", [B, A, ("c", "c", 14)]),
    )
    item = Item("dissolve", 18, 4, None)
    item.timeline = case.timeline
    case.timeline.tracks["video", 1].append(item)
    report = case.run(["c"])
    assert report["status"] == "updated" and item.start == 18
    assert "transition on Row 3" in " ".join(report["notUpdated"])


def test_a_lost_baseline_is_never_offered_for_the_next_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [("a", "a", 14), B, C])

    def broken(*_: Any, **__: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(cli, "write_baseline", broken)
    report = case.run("safe")
    assert report["status"] == "updated" and not report["baselineComplete"]
    assert any("disk full" in gap for gap in report["notUpdated"])
    assert "as the baseline next time" not in case.said[-1]


# Found by the second December 24 review.


def _where(case: Case) -> list[tuple[str, int, int]]:
    return sorted(
        (item.uid, item.start, item.duration)
        for members in case.timeline.tracks.values()
        for item in members
    )


def test_running_again_after_a_stop_does_not_move_the_rows_twice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """b and c had moved 4 frames; a rerun took that for hand work and added 4."""
    case = _finished(tmp_path, monkeypatch, [A, B, C], [("a", "a", 14), B, C])
    case.item("event-a").resize_ok = False
    with pytest.raises(UncertainResult):
        case.run("safe")
    case.item("event-a").resize_ok = True
    left = _where(case)
    assert ("native-event-b", 14, 10) in left
    case.output = tmp_path / "again"
    with pytest.raises(NeedsAction, match="stopped partway"):
        case.run("safe")
    assert _where(case) == left


@pytest.mark.parametrize("carried", [(12, 4), (0, 14)])
@pytest.mark.parametrize("new", [[A, C], [A, D, B, C]])
def test_a_clip_he_carried_over_the_next_row_stops_only_what_parts_them(
    new: list[tuple[str, str, int]],
    carried: tuple[int, int],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """a's clip lies over b on V2; b then left, or a new row opened under it."""
    changed = [*new[:-1], ("c", "c", 14)]
    case = _finished(tmp_path, monkeypatch, [A, B, C], changed)
    clip = case.item("event-a")
    case.timeline.tracks["video", 1].remove(clip)
    case.timeline.tracks.setdefault(("video", 2), []).append(clip)
    clip.start, clip.duration = carried
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["c"], case.said
    assert "moved or extended by hand" in report["rowsRefused"][0]["reason"]
    assert (clip.start, clip.duration) == carried
    assert _names(case) == [("b", 10), ("c", 20)]


@pytest.mark.parametrize("pinned", [True, False])
def test_music_pinned_where_a_row_ends_keeps_its_length(
    pinned: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def script(build: str, rows: list[tuple[str, str, int]]) -> tuple[Any, Any, Any]:
        document, manifest, view = _with_bed(_script(build, rows), "a", "c")
        end = {"kind": "row_edge", "blockId": "c", "edge": "end"}
        timing = {"sourceOutFrame": 30} if pinned else {"timelineOut": end}
        document["rowAudioSpans"] = [
            {"id": "span", "startRowId": "a", "endRowId": "c", "timing": timing}
        ]
        manifest["timeline"] = {"frameRate": view["timeline"]["frameRate"]}
        manifest["sources"] = [
            {
                "id": "src-song",
                "musicAudio": {"durationSamples": 480_000, "sampleRate": 48_000},
            }
        ]
        return document, manifest, view

    longer, shorter = ("b", "b", 15), ("c", "c", 5)
    case = Finished(
        tmp_path,
        monkeypatch,
        script("build-1", [A, B, C]),
        script("build-2", [A, longer, shorter]),
    )
    if pinned:
        with pytest.raises(NeedsAction, match="gives it a length of its own"):
            case.run(["b"])
        assert _names(case) == [("a", 0), ("b", 10), ("c", 20)]
    else:
        assert case.run(["b"])["status"] == "updated"
        timeline_baseline.load_baseline(case.output)
    assert case.item("bed").duration == (30 if pinned else 35)


@pytest.mark.parametrize(
    ("new", "stopped"),
    [
        ([A, B, C], True),  # c would open under the clip.
        ([A, C, B], False),  # Both travel, and b is still last.
        ([A, ("b", "b", 14)], False),
        ([("a", "a", 14), B], False),
    ],
)
def test_a_clip_he_laid_past_the_end_never_ends_up_over_a_new_last_row(
    new: list[tuple[str, str, int]], stopped: bool
) -> None:
    _, old_manifest, _ = _script("1", [A, B])
    _, new_manifest, _ = _script("2", new)
    old, now = row_extents(old_manifest), row_extents(new_manifest)
    rows = [
        {
            "rowId": row,
            "scriptChange": "unchanged" if row in old else "added",
            "baselineStartFrame": old[row][0] if row in old else None,
            "currentEndFrame": now[row][1],
            "shiftFrames": now[row][0] - old[row][0] if row in old else 0,
        }
        for row in now
    ]
    title = {
        "status": ["added"],
        "resolveItemId": "his",
        "trackKind": "video",
        "trackIndex": 2,
        "startFrame": 15,
        "durationFrames": 9,
    }
    _, problems = planning.editor_moves(
        {"rows": [{"rowId": None, "items": [title]}]},
        with_own_spans({"rows": rows}, old_manifest, new_manifest),
    )
    assert bool(problems) == stopped, problems


@pytest.mark.parametrize(
    ("old", "new", "texts", "alone", "other"),
    [
        # b is joined to c, the row after it.
        ([A, B, C], [A, ("c", "c", 20)], ("Two", "Two. Three"), "was2", "Row 2"),
        # The end of b is split off as d.
        ([A, B], [A, ("b", "b", 6), ("d", "d", 4)], ("Two now", "now"), "d", "Row 2"),
    ],
)
def test_half_of_a_join_or_a_split_is_never_applied(
    old: list[tuple[str, str, int]],
    new: list[tuple[str, str, int]],
    texts: tuple[str, str],
    alone: str,
    other: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before, after = _script("build-1", old), _script("build-2", new)
    says = {"b": texts[0], "c": "Three"}, {"b": "Two", new[-1][0]: texts[1]}
    for (document, _, _), said in zip((before, after), says, strict=True):
        for block in document["activeDraft"]["blocks"]:
            block["text"] = said.get(block["id"], block["text"])
    case = Finished(tmp_path, monkeypatch, before, after)
    with pytest.raises(NeedsAction, match=f"together.*Also name: {other}"):
        case.run([alone])
    assert len(case.project.timelines) == 1
    case.output = tmp_path / "both"
    assert case.run("safe")["baselineComplete"], case.said
    _holds(case.timeline, case.view)


# Found by the December 25 review: rows offered together when none works alone.


def test_half_of_a_split_is_not_applied_with_an_unrelated_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """b's last words become row d, which cannot be placed. c changes too."""
    old = _script("build-1", [A, B, C])
    new = _script("build-2", [A, ("b", "b", 6), ("d", "d", 4), ("c", "c", 14)])
    says = (
        {"b": "one two three four five six"},
        {"b": "one two three", "d": "four five six"},
    )
    for (document, _, _), said in zip((old, new), says, strict=True):
        for block in document["activeDraft"]["blocks"]:
            block["text"] = said.get(block["id"], block["text"])
    for event in new[2]["events"]:
        if event["id"] == "event-d":
            event["kind"] = event["v2Event"]["kind"] = "quote_box"
    case = Finished(tmp_path, monkeypatch, old, new)
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["c"]
    assert case.item("event-b").duration == 10


def test_half_of_a_moved_passage_is_not_applied_with_an_unrelated_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """b and c move as one passage. He trimmed c, so c is refused."""
    e, f, g = ("e", "e", 10), ("f", "f", 10), ("g", "g", 10)
    new = [A, D, e, g, B, C, ("f", "f", 14)]
    case = _finished(tmp_path, monkeypatch, [A, B, C, D, e, g, f], new)
    case.item("event-c").duration = 7
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["f"]
    assert _names(case)[1] == ("b", 10)


def test_rows_that_only_work_as_a_pair_do_not_need_an_unrelated_third(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = ("e", "e", 10)
    new = [("a", "a", 14), ("b", "b", 6), C, D, ("e", "e", 14)]
    case = _finished(tmp_path, monkeypatch, [A, B, C, D, e], new)
    raised = case.item("event-c")  # He moved it over a, so c has to stay.
    case.timeline.tracks["video", 1].remove(raised)
    case.timeline.tracks["video", 2] = [raised]
    raised.start = 0
    report = case.run(["a", "b"])
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["a", "b"]
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["e"]


def test_naming_another_row_does_not_let_half_of_a_join_through(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """d joins c across a script dissolve, so both are refused. b is removed."""
    old = _script("build-1", [A, B, C, D])
    new = _script("build-2", [A, ("c", "c", 20)])
    says = (
        {"c": "one two three", "d": "four five six"},
        {"c": "one two three four five six"},
    )
    for (document, _, _), said in zip((old, new), says, strict=True):
        for block in document["activeDraft"]["blocks"]:
            block["text"] = said.get(block["id"], block["text"])
    old[1]["transitions"] = [
        {
            "id": "t1",
            "fromRowId": "c",
            "toRowId": "d",
            "disposition": "apply",
            "outgoingEventId": "event-c",
            "incomingEventId": "event-d",
            "boundaryFrame": 30,
            "startFrame": 28,
            "endFrame": 32,
            "requestedDurationFrames": 4,
            "alignment": "center",
            "effectIdentity": {"name": "Cross Dissolve", "category": "video"},
        }
    ]
    case = Finished(tmp_path, monkeypatch, old, new)
    item = Item("dissolve", 28, 4, None)
    item.timeline = case.timeline
    case.timeline.tracks["video", 1].append(item)
    with pytest.raises(NeedsAction, match="both have to be updated together"):
        case.run(["c", "was2"])
    assert _names(case) == [("a", 0), ("b", 10), ("c", 20), ("d", 30)]
    assert len(case.project.timelines) == 1


@pytest.mark.parametrize("full_chain", [False, True])
def test_tied_picture_swaps_are_shown_and_chosen_together(
    full_chain: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = _script("build-1", [A, B, C])
    new = _script("build-2", [("a", "new-a", 10), ("b", "new-b", 10), C])
    old[0]["activeDraft"]["blocks"][0]["text"] = "One two three four five six"
    old[0]["activeDraft"]["blocks"][1]["text"] = "Seven eight nine"
    new[0]["activeDraft"]["blocks"][0]["text"] = "One two three"
    new[0]["activeDraft"]["blocks"][1]["text"] = "Four five six seven eight nine"
    assert row_changes(old[0], new[0]).units["a"][0] == ("a", "b")
    case = Finished(tmp_path, monkeypatch, old, new)

    if full_chain:
        monkeypatch.setattr(timeline_baseline, "_MAX_CHAIN", 0)
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["a", "b"]
    assert "Must be chosen together with Row 2" in case.said[0]
    assert "Must be chosen together with Row 1" in case.said[0]
