"""#1317: the thin Resolve layer makes the calls it means to, in a safe order.

``FakeResolve`` is written from the Resolve knowledge guide. Passing here
shows the calls fit together. It is not evidence that Resolve behaves this way.
"""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent import build_timeline_once
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.resolve_inventory import (
    ResolveUnavailable,
    TestNotRun,
    check,
    judge_preset,
    judge_transition,
)
from vera_timeline_agent.resolve_inventory_native import NativeResolve


class FakeItem:
    def __init__(self, name: str, start: int, end: int, kind: str = "video") -> None:
        self.name, self.start, self.end, self.kind = name, start, end, kind
        self.timeline: FakeTimeline | None = None
        self.path = ""

    def GetName(self) -> str:
        return self.name

    def GetStart(self) -> int:
        return self.start

    def GetEnd(self) -> int:
        return self.end

    def GetType(self) -> str:
        return self.kind

    def GetFusionCompCount(self) -> int:
        return 0

    def GetClipProperty(self, _key: str) -> str:
        return self.path

    def GetMediaId(self) -> str:
        return self.name

    def AddTransition(self, request: dict[str, Any]) -> bool:
        assert self.timeline is not None
        self.timeline.requests.append(request)
        half = request["duration"] // 2
        effect = FakeItem(
            request["type"], self.end - half, self.end + half, "transition"
        )
        self.timeline.items.append(effect)
        return True


class FakeTimeline:
    def __init__(self) -> None:
        self.items: list[FakeItem] = []
        self.requests: list[dict[str, Any]] = []

    def GetUniqueId(self) -> str:
        return "timeline"

    def SetStartTimecode(self, _value: str) -> bool:
        return True

    def GetStartFrame(self) -> int:
        return 0

    def GetTrackCount(self, _kind: str) -> int:
        return 1

    def SetTrackName(self, *_args: object) -> bool:
        return True

    def GetItemListInTrack(self, _kind: str, _index: int) -> list[FakeItem]:
        return list(self.items)


class FakeProject:
    """Both the project and its media pool."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.timeline: FakeTimeline | None = None
        self.format = "mp4"
        self.loads = True
        self.changes_folder = False
        self.settings: dict[str, Any] = {}
        self.jobs: list[dict[str, Any]] = []
        self.rendering = False
        self.app: FakeResolve | None = None

    def GetUniqueId(self) -> str:
        return self.name

    def GetName(self) -> str:
        return self.name

    def GetMediaPool(self) -> FakeProject:
        return self

    def SetSetting(self, _key: str, _value: str) -> bool:
        return True

    def ImportMedia(self, paths: list[str]) -> list[FakeItem]:
        found = []
        for path in paths:
            item = FakeItem(Path(path).stem, 0, 0)
            item.path = path
            found.append(item)
        return found

    def CreateEmptyTimeline(self, _name: str) -> FakeTimeline:
        self.timeline = FakeTimeline()
        return self.timeline

    def GetCurrentTimeline(self) -> FakeTimeline | None:
        return self.timeline

    def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[FakeItem]:
        assert self.timeline is not None
        for info in infos:
            start = info["recordFrame"]
            length = info["endFrame"] - info["startFrame"]
            item = FakeItem(info["mediaPoolItem"].name, start, start + length)
            item.timeline = self.timeline
            self.timeline.items.append(item)
        return self.timeline.items

    def IsRenderingInProgress(self) -> bool:
        return self.rendering

    def GetRenderJobList(self) -> list[dict[str, Any]]:
        return self.jobs

    def GetRenderJobStatus(self, _job: str) -> dict[str, str]:
        return {"JobStatus": "Complete"}

    def GetRenderPresetList(self) -> list[str]:
        return ["H.264 Master"]

    def GetRenderCodecs(self, _format: str) -> dict[str, str]:
        return {"Apple ProRes 422": "ProRes422"}

    def SetCurrentRenderFormatAndCodec(self, name: str, _codec: str) -> bool:
        self.format = name
        return True

    def GetCurrentRenderFormatAndCodec(self) -> dict[str, str]:
        return {"format": self.format, "codec": "x"}

    def LoadRenderPreset(self, _name: str) -> bool:
        if self.app:
            self.app.page = "deliver"
        if self.loads:
            self.format = "mp4"
        return True

    def SetRenderSettings(self, settings: dict[str, Any]) -> bool:
        self.settings = settings
        return True

    def AddRenderJob(self) -> str:
        target = "/elsewhere" if self.changes_folder else self.settings["TargetDir"]
        self.jobs.append({"JobId": "job", "TargetDir": target})
        return "job"

    def StartRendering(self, _jobs: list[str], _interactive: bool) -> bool:
        brand = b"isom" if self.format == "mp4" else b"qt  "
        folder = Path(self.settings["TargetDir"])
        (folder / f"vera-test.{self.format}").write_bytes(b"\0\0\0\x14ftyp" + brand)
        return True


class FakeResolve:
    """The app and its project manager."""

    def __init__(self) -> None:
        self.mine = FakeProject("Producer project")
        self.current: FakeProject | None = self.mine
        self.created: list[FakeProject] = []
        self.closed: list[str] = []
        self.loads = True
        self.changes_folder = False
        self.own_presets: set[str] = set()
        self.page = "edit"
        self.opens_pages = True

    def GetProductName(self) -> str:
        return "DaVinci Resolve Studio"

    def GetVersion(self) -> list[object]:
        return [21, 2, 0, 6, ""]

    def GetCurrentPage(self) -> str:
        return self.page

    def OpenPage(self, page: str) -> bool:
        if self.opens_pages:
            self.page = page
        return self.opens_pages

    def GetProjectManager(self) -> FakeResolve:
        return self

    def GetCurrentProject(self) -> FakeProject | None:
        return self.current

    def GetProjectListInCurrentFolder(self) -> list[str]:
        return ["Producer project"]

    def CreateProject(self, name: str) -> FakeProject:
        project = FakeProject(name)
        project.app = self
        project.loads, project.changes_folder = self.loads, self.changes_folder
        self.created.append(project)
        self.current = project
        return project

    def CloseProject(self, project: FakeProject) -> bool:
        self.closed.append(project.name)
        self.current = None
        return True

    def ExportRenderPreset(self, name: str, path: str) -> bool:
        # As seen on 21.2.1: Resolve's own presets are refused, and the path is
        # a folder that gets "<name>.xml".
        if name in self.own_presets:
            return False
        Path(path).mkdir(exist_ok=True)
        (Path(path) / f"{name}.xml").write_text(name, encoding="utf-8")
        return True


@pytest.fixture
def resolve(monkeypatch: pytest.MonkeyPatch) -> FakeResolve:
    app = FakeResolve()

    @contextmanager
    def free() -> Iterator[None]:
        yield

    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", free)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda _app: app)
    monkeypatch.setattr(NativeResolve, "installed", lambda _self: True)
    monkeypatch.setattr(NativeResolve, "running", lambda _self: True)
    return app


needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")


def test_a_check_only_reads(resolve: FakeResolve, tmp_path: Path) -> None:
    inventory = check(NativeResolve(tmp_path), {})
    assert (inventory.outcome, inventory.version) == ("checked", "21.2.0.6")
    presets = [item for item in inventory.items if item.kind == "render_preset"]
    assert [item.name for item in presets] == ["H.264 Master"]
    assert presets[0].fingerprint
    assert (resolve.created, resolve.closed) == ([], [])
    # The bundled pack isn't where this layer assumes, so nothing can go missing.
    assert inventory.lists is not None
    assert inventory.lists["fusion_transition"].status == "partial"


def test_an_exported_preset_is_read_from_the_folder_resolve_writes(
    resolve: FakeResolve,
) -> None:
    resolve.own_presets = {"H.264 Master"}
    with NativeResolve().session() as session:
        assert session.export_render_preset("My MP4") == b"My MP4"
        # Twice, because the command records two copies.
        assert session.export_render_preset("My MP4") == b"My MP4"
        assert session.export_render_preset("H.264 Master") is None


@needs_ffmpeg
def test_transition_request_matches_the_measured_one(resolve: FakeResolve) -> None:
    reading = NativeResolve().test_transition("simple", "Cross Dissolve")
    judge_transition("builtin_transition", "Cross Dissolve", reading)
    (project,) = resolve.created
    assert project.timeline is not None
    assert project.timeline.requests == [
        {
            "type": "Cross Dissolve",
            "category": "simple",
            "position": "end",
            "alignment": "center",
            "duration": 24,
        }
    ]
    assert resolve.closed == [project.name]
    assert resolve.mine.timeline is None


@needs_ffmpeg
def test_preset_starts_from_mov_so_a_load_that_does_nothing_fails(
    resolve: FakeResolve,
) -> None:
    judge_preset(NativeResolve().test_preset("H.264 Master"))
    resolve.current = resolve.mine
    resolve.loads = False
    reading = NativeResolve().test_preset("H.264 Master")
    assert (reading.loaded, reading.file_suffix) == (True, ".mov")
    # Every throwaway project was closed, even though one test failed.
    assert resolve.closed == [project.name for project in resolve.created]


@needs_ffmpeg
def test_a_second_preset_can_be_tested_straight_after_the_first(
    resolve: FakeResolve,
) -> None:
    judge_preset(NativeResolve().test_preset("H.264 Master"))
    assert resolve.page == "edit"
    resolve.current = resolve.mine
    judge_preset(NativeResolve().test_preset("H.264 Master"))


@needs_ffmpeg
def test_a_refused_page_change_is_reported_and_the_passed_test_still_counts(
    resolve: FakeResolve, capsys: pytest.CaptureFixture[str]
) -> None:
    judge_preset(NativeResolve().test_preset("H.264 Master"))
    assert capsys.readouterr().err == ""
    resolve.current = resolve.mine
    resolve.opens_pages = False
    judge_preset(NativeResolve().test_preset("H.264 Master"))
    assert resolve.page == "deliver"
    assert "didn't go back to the Edit page" in capsys.readouterr().err


@needs_ffmpeg
def test_a_preset_with_its_own_folder_is_never_rendered(resolve: FakeResolve) -> None:
    resolve.changes_folder = True
    with pytest.raises(TestNotRun, match="own folder"):
        NativeResolve().test_preset("H.264 Master")
    assert len(resolve.closed) == 1


def test_nothing_is_created_while_resolve_is_rendering(resolve: FakeResolve) -> None:
    resolve.mine.rendering = True
    with pytest.raises(TestNotRun):
        NativeResolve().test_transition("simple", "Push")
    assert resolve.created == []


def test_busy_and_unreachable_are_told_apart(
    resolve: FakeResolve, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: object) -> Any:
        raise NeedsAction("no")

    monkeypatch.setattr(build_timeline_once, "_external_resolve", refuse)
    with pytest.raises(ResolveUnavailable) as gone, NativeResolve().session():
        pass
    assert gone.value.outcome == "no_connection"

    @contextmanager
    def held() -> Iterator[None]:
        raise NeedsAction("held")
        yield

    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", held)
    with pytest.raises(ResolveUnavailable) as busy, NativeResolve().session():
        pass
    assert busy.value.outcome == "busy"
