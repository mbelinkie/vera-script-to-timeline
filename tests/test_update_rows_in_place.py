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
from vera_timeline_agent import update_timeline_cli as cli
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.build_timeline_once import exclusive_resolve_build
from vera_timeline_agent.observe_timeline_cli import observe_current
from vera_timeline_agent.row_timeline_map import (
    make_row_timeline_map,
    observe_item_details,
)
from vera_timeline_agent.timeline_mixed import row_extents
from vera_timeline_agent.timeline_rows import with_own_spans
from vera_timeline_agent.workflow_v2 import _MARKER_COLORS, _marker_stamp, _stamp

SCENARIOS = Path(__file__).parent / "data" / "review_scenarios"


class RowMedia(Media):
    """An imported Media Pool item: its own entry, and usable as a still."""

    def GetUniqueId(self) -> str:
        return f"pool-import-{self.name}"

    def GetClipProperty(self, key: str) -> Any:
        return "24" if key == "FPS" else None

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
        item = RowItem(f"new-{kind}-{name}-{start}", start, length, Media(name))
        item.source_start = info["startFrame"]
        item.timeline = self.current
        track.append(item)
        return [item]

    def ImportMedia(self, paths: list[str]) -> list[Media]:
        self.imported.extend(paths)
        self.handles = [
            *getattr(self, "handles", []),
            *(RowMedia(Path(path).stem) for path in paths),
        ]
        return self.handles[-len(paths) :]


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


def test_a_clip_he_laid_over_a_row_never_ends_up_over_the_next_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], [("a", "a", 5), B, C])
    his = _hand_clip(case, "his", 5, 4)
    with pytest.raises(NeedsAction, match="too short to hold it"):
        case.run(["a"])
    assert his.start == 5 and len(case.project.timelines) == 1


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
