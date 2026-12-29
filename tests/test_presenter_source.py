"""Presenter grade source (#94) against a small stand-in for Resolve.

The stand-in copies what Studio 21.1.1 build 10 did in the live check: a new
timeline's A1 is stereo, CreateCompoundClip returns nothing for picture plus
sound although it works, and audio items answer False for picture properties.
"""

from __future__ import annotations

from dataclasses import replace
from fractions import Fraction
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent import presenter_conform as pc
from vera_timeline_agent import presenter_source as ps
from vera_timeline_agent.presenter_setup import (
    Composition,
    Framings,
    SetupError,
    load_setup,
)

RATE = Fraction(30000, 1001)
START = 108000


class Clip:
    def __init__(
        self, name: str, kind: str, size: str, frames: int, path: str = ""
    ) -> None:
        self.name = name
        self.props = {
            "Type": kind,
            "Resolution": size,
            "Frames": str(frames),
            "File Path": path,
        }

    def GetName(self) -> str:
        return self.name

    def GetMediaId(self) -> str:
        return str(id(self))

    def GetClipProperty(self, key: str) -> str:
        return self.props[key]


class Item:
    def __init__(self, clip: Clip, kind: str, start: int, end: int, record: int):
        self.clip, self.kind = clip, kind
        self.name, self.color = clip.name, ""
        self.left, self.length, self.record = start, end - start, record
        self.props = Composition(1.0, 1.0).properties()

    def GetUniqueId(self) -> str:
        return str(id(self))

    def GetName(self) -> str:
        return self.name

    def SetName(self, name: str) -> bool:
        self.name = name
        return True

    def SetClipColor(self, color: str) -> bool:
        self.color = color
        return True

    def GetClipColor(self) -> str:
        return self.color

    def GetProperties(self) -> dict[str, Any]:
        assert self.kind == "video"
        return {
            "TransformEnabled": True,
            "DynamicZoomEnabled": False,
            "AnchorPointX": 0,
            "AnchorPointY": 0,
            "FlipX": False,
            "FlipY": False,
            **self.props,
        }

    def GetStart(self, _subframe: bool) -> int:
        return self.record

    def GetDuration(self, _subframe: bool) -> int:
        return self.length

    def GetLeftOffset(self, _subframe: bool) -> int:
        return self.left

    def GetMediaPoolItem(self) -> Clip:
        return self.clip

    def GetProperty(self, key: str) -> Any:
        return self.props[key] if self.kind == "video" else False

    def SetProperty(self, key: str, value: float) -> bool:
        if self.kind != "video":
            return False
        self.props[key] = value
        return True


class Timeline:
    def __init__(self, name: str, project: Project) -> None:
        self.name, self.project = name, project
        self.settings = dict(project.settings)
        self.audio_types = ["stereo"]
        self.tracks: dict[str, list[Item]] = {"video": [], "audio": []}

    def GetUniqueId(self) -> str:
        return str(id(self))

    def GetName(self) -> str:
        return self.name

    def GetStartFrame(self) -> int:
        return START

    def SetSetting(self, key: str, value: str) -> bool:
        self.settings[key] = value
        return True

    def GetSetting(self, key: str) -> str:
        return self.settings[key]

    def AddTrack(self, _kind: str, subtype: str) -> bool:
        self.audio_types.append(subtype)
        return True

    def DeleteTrack(self, _kind: str, index: int) -> bool:
        del self.audio_types[index - 1]
        return True

    def GetTrackSubType(self, _kind: str, index: int) -> str:
        return self.audio_types[index - 1]

    def GetItemListInTrack(self, kind: str, _index: int) -> list[Item]:
        return self.tracks[kind]

    def GetTrackCount(self, _kind: str) -> int:
        return 1

    def DeleteClips(self, items: list[Item], _ripple: bool) -> bool:
        for track in self.tracks.values():
            track[:] = [item for item in track if item not in items]
        return True

    def CreateCompoundClip(self, items: list[Item], info: dict[str, str]) -> None:
        if self.project.fail == "compound":
            return None
        size = (
            f"{self.settings['timelineResolutionWidth']}"
            f"x{self.settings['timelineResolutionHeight']}"
        )
        compound = Clip(info["name"], "Compound", size, items[0].length)
        for item in items:
            item.clip = compound
        return None


class Folder:
    def __init__(self, name: str) -> None:
        self.name = name
        self.folders: list[Folder] = []

    def GetName(self) -> str:
        return self.name

    def GetSubFolderList(self) -> list[Folder]:
        return self.folders


class Pool:
    def __init__(self, project: Project) -> None:
        self.project, self.root = project, Folder("Master")

    def GetRootFolder(self) -> Folder:
        return self.root

    def AddSubFolder(self, parent: Folder, name: str) -> Folder:
        parent.folders.append(Folder(name))
        return parent.folders[-1]

    def SetCurrentFolder(self, _folder: Folder) -> bool:
        return True

    def ImportMedia(self, paths: list[str]) -> list[Clip]:
        size, frames = self.project.media
        # Not in the order asked for: Resolve does not promise one.
        return [
            Clip(Path(paths[1]).name, "Audio", "", frames, paths[1]),
            Clip(Path(paths[0]).name, "Video + Audio", size, frames, paths[0]),
        ]

    def CreateEmptyTimeline(self, name: str) -> Timeline:
        timeline = Timeline(name, self.project)
        self.project.timelines.append(timeline)
        self.project.current = timeline
        return timeline

    def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
        info = infos[0]
        timeline = self.project.current
        assert timeline is not None
        kinds = {1: ["video"], 2: ["audio"]}.get(
            info.get("mediaType", 0), ["video", "audio"]
        )
        made = [
            Item(
                info["mediaPoolItem"],
                kind,
                info["startFrame"],
                info["endFrame"],
                info["recordFrame"],
            )
            for kind in kinds
        ]
        for item in made:
            timeline.tracks[item.kind].append(item)
        return made[:1]


class Project:
    def __init__(self, name: str, media: tuple[str, int]) -> None:
        self.name, self.media = name, media
        self.settings = {
            "timelineFrameRate": "24",
            "timelineResolutionWidth": "1920",
            "timelineResolutionHeight": "1080",
            "timelineInputResMismatchBehavior": "centerCrop",
        }
        self.timelines: list[Timeline] = []
        self.current: Timeline | None = None
        self.pool = Pool(self)
        self.fail = ""

    def GetUniqueId(self) -> str:
        return str(id(self))

    def GetName(self) -> str:
        return self.name

    def SetSetting(self, key: str, value: str) -> bool:
        self.settings[key] = value
        return True

    def GetSetting(self, key: str) -> str:
        return self.settings[key]

    def GetMediaPool(self) -> Pool:
        return self.pool

    def GetTimelineCount(self) -> int:
        return len(self.timelines)

    def GetTimelineByIndex(self, index: int) -> Timeline:
        return self.timelines[index - 1]

    def SetCurrentTimeline(self, timeline: Timeline) -> bool:
        self.current = timeline
        return True


class Resolve:
    """Also the project manager."""

    def __init__(self, media: tuple[str, int] = ("3840x2160", 7320)) -> None:
        self.media = media
        self.projects: dict[str, Project] = {}
        self.current: Project | None = None
        self.saved = self.closed = 0
        self.fail = ""

    def GetProjectManager(self) -> Resolve:
        return self

    def GetProjectListInCurrentFolder(self) -> list[str]:
        return list(self.projects)

    def CreateProject(self, name: str) -> Project:
        self.current = self.projects[name] = Project(name, self.media)
        self.current.fail = self.fail
        return self.current

    def GetCurrentProject(self) -> Project | None:
        return self.current

    def SaveProject(self) -> bool:
        self.saved += 1
        return True

    def CloseProject(self, _project: Project) -> bool:
        self.closed += 1
        self.current = None
        return True

    def LoadProject(self, name: str) -> Project:
        project = self.projects[name]
        if self.fail == "zoom lost on reopen":
            for timeline in project.timelines:
                for item in timeline.tracks["video"]:
                    item.props.update(ZoomX=1.0, ZoomY=1.0)
        if self.fail == "earlier rotation lost on reopen":
            earlier = next(t for t in project.timelines if t.name == "First cut")
            earlier.tracks["video"][0].props["RotationAngle"] = 0.0
        self.current = project
        return project


def recording(
    width: int = 3840, height: int = 2160, frames: int = 7320
) -> ps.Recording:
    return ps.Recording(
        Path("/media/semi1b.mp4"), Path("/media/clean.wav"), width, height, RATE, frames
    )


def test_tight_zoom_is_pixel_for_pixel_and_never_shrinks() -> None:
    assert ps.tight_zoom((3840, 2160), (1920, 1080)) == 2.0
    assert ps.tight_zoom((1920, 1080), (1920, 1080)) == 1.0
    assert ps.tight_zoom((1280, 720), (1920, 1080)) == 1.0


def test_cleaned_audio_must_match_the_video_length() -> None:
    samples = round(7320 / RATE * ps.AUDIO_RATE)
    ps.check_lengths(7320, RATE, samples)
    with pytest.raises(ps.SourceError, match="not the same length"):
        ps.check_lengths(7320, RATE, samples - ps.AUDIO_RATE)


def test_builds_a_full_size_source_and_framed_pieces_that_survive_reopen() -> None:
    resolve = Resolve()
    built = ps.build_source(resolve, recording(), project_name="P", sample=True)

    project = resolve.projects["P"]
    assert project.settings["timelineFrameRate"] == "29.97"
    assert project.settings["timelineInputResMismatchBehavior"] == "scaleToFit"
    assert (resolve.saved, resolve.closed) == (1, 1)
    source, sample = project.timelines
    assert project.current is source
    assert source.settings["timelineResolutionWidth"] == "3840"
    assert source.audio_types == ["mono"]
    assert [
        item.clip.name for item in source.tracks["video"] + source.tracks["audio"]
    ] == [
        "semi1b SOURCE",
        "semi1b SOURCE",
    ]
    tight, wide = sample.tracks["video"]
    assert (tight.props["ZoomX"], tight.props["ZoomY"]) == (2.0, 2.0)
    assert (wide.props["ZoomX"], wide.props["ZoomY"]) == (1.0, 1.0)
    assert [(item.left, item.record - START) for item in sample.tracks["audio"]] == [
        (piece.start, piece.offset) for piece in built.pieces
    ]
    text = ps.report(built)
    assert "zoom 2 (pixel for pixel)" in text
    assert "not 4K" not in text


def test_smaller_recording_is_built_at_its_own_size_and_says_so() -> None:
    resolve = Resolve(media=("1920x1080", 600))
    built = ps.build_source(
        resolve, recording(1920, 1080, 600), project_name="P", sample=True
    )
    source = resolve.projects["P"].timelines[0]
    assert source.settings["timelineResolutionHeight"] == "1080"
    text = ps.report(built)
    assert "1920x1080, not 4K" in text
    assert "tight and wide are the same picture" in text


@pytest.mark.parametrize(
    ("fail", "message"),
    [
        ("compound", "does not hold the whole picture"),
        ("zoom lost on reopen", "tight piece did not read back"),
    ],
)
def test_refuses_when_resolve_does_not_read_back_as_built(
    fail: str, message: str
) -> None:
    resolve = Resolve()
    resolve.fail = fail
    with pytest.raises(ps.SourceError, match=message):
        ps.build_source(resolve, recording(), project_name="P", sample=True)


def test_a_failed_build_says_what_it_left_behind() -> None:
    resolve = Resolve()
    resolve.fail = "compound"
    with pytest.raises(ps.SourceError, match='unfinished project "P" is left'):
        ps.build_source(resolve, recording(), project_name="P")


def test_refuses_an_existing_project_name_and_a_second_source() -> None:
    resolve = Resolve()
    ps.build_source(resolve, recording(), project_name="P")
    with pytest.raises(ps.SourceError, match="already exists"):
        ps.build_source(resolve, recording(), project_name="P")
    with pytest.raises(ps.SourceError, match="already has a source"):
        ps.build_source(resolve, recording(), project_name="P", existing_project=True)


def test_existing_project_must_be_open_and_at_the_recording_rate() -> None:
    resolve = Resolve()
    with pytest.raises(ps.SourceError, match="Open the project"):
        ps.build_source(resolve, recording(), project_name="P", existing_project=True)
    resolve.CreateProject("P")
    with pytest.raises(ps.SourceError, match=r"not 29\.97 fps"):
        ps.build_source(resolve, recording(), project_name="P", existing_project=True)


DAY = "2026-12-23"
WIDE = Composition(1.06, 1.05, 9, -2, 1.5)
TIGHT = Composition(2, 2, -25, 14, -0.5)


def _local_recording(folder: Path, stem: str) -> ps.Recording:
    video, audio = folder / f"{stem}.mp4", folder / f"{stem}.wav"
    video.write_text(f"test video {stem}")
    audio.write_text(f"test audio {stem}")
    return replace(recording(), video=video, audio=audio)


def _first_setup(resolve: Resolve, setup: Path, first: ps.Recording) -> Timeline:
    ps.build_source(
        resolve,
        first,
        project_name="P",
        setup_file=setup,
        shoot_day=DAY,
        new_shoot_day=True,
    )
    return resolve.projects["P"].timelines[-1]


def _conform_recording(
    resolve: Resolve, setup: Path, recording: ps.Recording, title: str
) -> Timeline:
    project = resolve.projects["P"]
    compound = ps.check_source(project, recording, ps.Names.of(recording.stem))
    profile = ps.recording_setup(project, recording, setup, compound)
    edit = project.pool.CreateEmptyTimeline(title)
    stub = Clip("stand-in", "Video", "", 120)
    edit.tracks["video"].append(Item(stub, "video", 0, 120, START))
    row_map = {
        "rows": [
            {
                "items": [
                    {
                        "eventId": "stand-in",
                        "resolveItemId": edit.tracks["video"][0].GetUniqueId(),
                    }
                ]
            }
        ]
    }
    plan = pc.Plan(
        (
            pc.Take("wide", ps.Piece(0, 60, 0, "wide")),
            pc.Take("tight", ps.Piece(60, 120, 60, "tight")),
        ),
        ("stand-in",),
    )
    pc.conform_timeline(
        resolve,
        "P",
        title,
        recording,
        plan,
        row_map,
        pc.other_timelines(project, title),
        profile=profile,
    )
    return edit


@pytest.mark.parametrize("lose_earlier_rotation", [False, True])
def test_captures_the_day_default_and_later_edits_belong_to_one_recording(
    tmp_path: Path,
    lose_earlier_rotation: bool,
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    first, second, third = [
        _local_recording(tmp_path, stem) for stem in ("a", "b", "c")
    ]
    sample = _first_setup(resolve, setup, first)
    tight, wide = sample.tracks["video"]
    tight.props.update(TIGHT.properties())
    wide.props.update(WIDE.properties())
    got = ps.capture_setup(
        resolve,
        first,
        project_name="P",
        setup_file=setup,
        grade="confirmed",
        set_day_default=True,
        day_grade_still="Dec 23 base",
    )
    assert got["framings"] == {"wide": WIDE.properties(), "tight": TIGHT.properties()}
    assert (resolve.saved, resolve.closed) == (1, 1)  # Capture only reads Resolve.

    inherited = ps.build_source(
        resolve,
        second,
        project_name="P",
        existing_project=True,
        setup_file=setup,
        shoot_day=DAY,
    )
    assert inherited.setup is not None
    assert inherited.setup["framings"] == got["framings"]
    assert inherited.setup["grade"] == "pending"
    assert inherited.setup["grade_reference"] == "Dec 23 base"
    assert "Grade pending" in ps.report(inherited)
    sample_b = resolve.projects["P"].timelines[-1]
    tight_b, wide_b = sample_b.tracks["video"]
    assert tight_b.props == tight.props and wide_b.props == wide.props
    first_cut = _conform_recording(resolve, setup, first, "First cut")
    assert [item.props for item in first_cut.tracks["video"]] == [
        WIDE.properties(),
        TIGHT.properties(),
    ]

    wide_b.props["RotationAngle"] = -3
    tight_b.props["Pan"] = 5
    revised = ps.capture_setup(
        resolve,
        second,
        project_name="P",
        setup_file=setup,
        grade="confirmed",
    )
    assert not revised["framing_default"]
    assert revised["framings"]["wide"]["RotationAngle"] == -3
    assert revised["framings"]["tight"]["Pan"] == 5
    assert revised["grade"] == "confirmed"
    if lose_earlier_rotation:
        resolve.fail = "earlier rotation lost on reopen"
        with pytest.raises(pc.ConformError, match="An earlier timeline"):
            _conform_recording(resolve, setup, second, "Second cut")
        return
    second_cut = _conform_recording(resolve, setup, second, "Second cut")
    assert [item.props for item in second_cut.tracks["video"]] == [
        revised["framings"]["wide"],
        revised["framings"]["tight"],
    ]
    assert [item.props for item in first_cut.tracks["video"]] == [
        WIDE.properties(),
        TIGHT.properties(),
    ]
    first_new_cut = _conform_recording(resolve, setup, first, "First recording recut")
    assert [item.props for item in first_new_cut.tracks["video"]] == [
        WIDE.properties(),
        TIGHT.properties(),
    ]
    third_built = ps.build_source(
        resolve,
        third,
        project_name="P",
        existing_project=True,
        setup_file=setup,
        shoot_day=DAY,
    )
    assert (
        third_built.setup is not None
        and third_built.setup["framings"] == got["framings"]
    )
    data = load_setup(setup, resolve.projects["P"].GetUniqueId())
    assert data["recordings"]["a"] == got
    assert data["days"][DAY]["framings"] == got["framings"]
    assert wide.props == WIDE.properties() and tight.props == TIGHT.properties()


@pytest.mark.parametrize("day", [None, "2026-02-30", "2026-12-24"])
def test_configured_ingest_refuses_missing_or_unrecognized_day(
    tmp_path: Path, day: str | None
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    _first_setup(resolve, setup, _local_recording(tmp_path, "a"))
    with pytest.raises(SetupError, match="shoot day"):
        ps.build_source(
            resolve,
            _local_recording(tmp_path, "b"),
            project_name="P",
            existing_project=True,
            setup_file=setup,
            shoot_day=day,
        )
    assert len(resolve.projects["P"].timelines) == 2


@pytest.mark.parametrize("reading", [None, False, float("nan"), float("inf"), "1.5"])
def test_missing_or_invalid_reading_leaves_recording_and_day_unchanged(
    tmp_path: Path, reading: Any
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    first = _local_recording(tmp_path, "a")
    sample = _first_setup(resolve, setup, first)
    prior = setup.read_bytes()
    wide = sample.tracks["video"][1]
    wide.props["RotationAngle"] = reading
    with pytest.raises(SetupError, match="RotationAngle"):
        ps.capture_setup(
            resolve, first, project_name="P", setup_file=setup, set_day_default=True
        )
    assert setup.read_bytes() == prior


@pytest.mark.parametrize(
    "wrong", ["files", "sample source", "sample timeline", "anchor"]
)
def test_capture_refuses_wrong_identity_or_unsupported_transform(
    tmp_path: Path, wrong: str
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    first = _local_recording(tmp_path, "a")
    sample = _first_setup(resolve, setup, first)
    prior = setup.read_bytes()
    wide = sample.tracks["video"][1]
    message = {
        "files": "different recording files",
        "sample source": "wide piece did not read back",
        "sample timeline": "different sample timeline",
        "anchor": "neutral anchor",
    }[wrong]
    if wrong == "files":
        first.video.write_text("different file under the same name")
    elif wrong == "sample source":
        wide.clip = Clip(wide.clip.name, "Compound", "3840x2160", first.frames)
    elif wrong == "sample timeline":
        resolve.projects["P"].timelines[-1] = Timeline(sample.name, sample.project)
    else:
        wide.props["AnchorPointX"] = 5
    with pytest.raises((SetupError, ps.SourceError), match=message):
        ps.capture_setup(resolve, first, project_name="P", setup_file=setup)
    assert setup.read_bytes() == prior


def test_cli_ingests_and_captures_from_the_fake_without_a_native_save(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from contextlib import nullcontext

    from vera_timeline_agent import build_timeline_once as normal_build

    resolve = Resolve()
    first = _local_recording(tmp_path, "a")
    setup = tmp_path / "setup.json"
    monkeypatch.setattr(ps, "probe", lambda *args: first)
    monkeypatch.setattr(normal_build, "_external_resolve", lambda _: resolve)
    monkeypatch.setattr(normal_build, "exclusive_resolve_build", nullcontext)
    args = [str(first.video), "--audio", str(first.audio), "--setup", str(setup)]
    assert (
        ps.main([*args, "--project", "P", "--shoot-day", DAY, "--new-shoot-day"]) == 0
    )
    sample = resolve.projects["P"].timelines[-1]
    sample.tracks["video"][1].props.update(WIDE.properties())
    assert (
        ps.main([*args, "--existing-project", "P", "--capture", "--set-day-default"])
        == 0
    )
    data = load_setup(setup, resolve.projects["P"].GetUniqueId())
    assert data["days"][DAY]["framings"]["wide"] == WIDE.properties()
    assert (resolve.saved, resolve.closed) == (1, 1)


def test_promoting_pending_framing_keeps_the_confirmed_day_grade(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    from contextlib import nullcontext

    from vera_timeline_agent import build_timeline_once as normal_build

    resolve = Resolve()
    setup = tmp_path / "setup.json"
    recordings = {stem: _local_recording(tmp_path, stem) for stem in ("a", "b", "c")}
    monkeypatch.setattr(ps, "probe", lambda video, _: recordings[video.stem])
    monkeypatch.setattr(normal_build, "_external_resolve", lambda _: resolve)
    monkeypatch.setattr(normal_build, "exclusive_resolve_build", nullcontext)

    def run(stem: str, *options: str) -> str:
        recording = recordings[stem]
        args = [
            str(recording.video),
            "--audio",
            str(recording.audio),
            "--setup",
            str(setup),
        ]
        assert ps.main([*args, *options]) == 0
        return capsys.readouterr().out

    run("a", "--project", "P", "--shoot-day", DAY, "--new-shoot-day")
    capture = ("--existing-project", "P", "--capture", "--set-day-default")
    run("a", *capture, "--grade-status", "confirmed", "--day-grade-still", "A base")
    ingest = ("--existing-project", "P", "--shoot-day", DAY)
    assert "A base" in run("b", *ingest)
    project = resolve.projects["P"]
    tight, wide = project.timelines[-1].tracks["video"]
    tight.props.update(TIGHT.properties())
    wide.props.update(WIDE.properties())
    run("b", *capture)

    assert "A base" in run("c", *ingest)
    data = load_setup(setup, project.GetUniqueId())
    assert data["recordings"]["b"]["grade"] == "pending"
    assert data["days"][DAY]["grade"] == "confirmed"
    assert data["days"][DAY]["grade_still"] == "A base"
    assert data["recordings"]["c"]["framings"] == {
        "wide": WIDE.properties(),
        "tight": TIGHT.properties(),
    }
    tight_c, wide_c = project.timelines[-1].tracks["video"]
    assert (tight_c.props, wide_c.props) == (tight.props, wide.props)


def test_failed_setup_publication_preserves_the_previous_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    first = _local_recording(tmp_path, "a")
    sample = _first_setup(resolve, setup, first)
    prior = setup.read_bytes()
    sample.tracks["video"][1].props.update(WIDE.properties())

    def refuse_replace(staged: Path, target: Path) -> Path:
        assert staged.parent == target.parent and target == setup
        raise PermissionError("fake replacement failure")

    monkeypatch.setattr(Path, "replace", refuse_replace)
    with pytest.raises(SetupError, match="Cannot save recording setup"):
        ps.capture_setup(
            resolve, first, project_name="P", setup_file=setup, set_day_default=True
        )
    assert setup.read_bytes() == prior
    assert not list(tmp_path.glob(".presenter-setup-*"))


def test_ingest_retries_only_publication_after_the_recording_was_saved(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    first = _local_recording(tmp_path, "a")
    replace_file = Path.replace
    fail_once = True

    def replace_setup(staged: Path, target: Path) -> Path:
        nonlocal fail_once
        if target == setup and fail_once:
            fail_once = False
            raise PermissionError("fake replacement failure")
        return replace_file(staged, target)

    monkeypatch.setattr(Path, "replace", replace_setup)
    with pytest.raises(SetupError, match=r"The recording is saved\. Retry ingest"):
        _first_setup(resolve, setup, first)
    assert not setup.exists()
    project = resolve.projects["P"]
    grade, sample = project.timelines
    retry = partial(
        ps.build_source,
        resolve,
        first,
        project_name="P",
        existing_project=True,
        setup_file=setup,
        shoot_day=DAY,
        new_shoot_day=True,
    )
    project.timelines[1] = Timeline(sample.name, project)
    with pytest.raises(SetupError, match="sample changed identity"):
        retry()
    assert not setup.exists()
    project.timelines[1] = sample

    built = retry()
    assert (resolve.saved, resolve.closed) == (1, 1)
    assert project.timelines == [grade, sample]
    assert built.setup is not None
    assert built.setup["source"] == grade.tracks["video"][0].clip.GetMediaId()
    assert built.setup["sample"] == sample.GetUniqueId()
    assert not list(tmp_path.glob(".*.pending"))
    assert (
        ps.capture_setup(resolve, first, project_name="P", setup_file=setup)
        == built.setup
    )


def test_fresh_setup_keeps_the_day_without_inheriting_a_different_raster(
    tmp_path: Path,
) -> None:
    resolve = Resolve()
    setup = tmp_path / "setup.json"
    first = _local_recording(tmp_path, "a")
    sample = _first_setup(resolve, setup, first)
    sample.tracks["video"][1].props.update(WIDE.properties())
    ps.capture_setup(
        resolve,
        first,
        project_name="P",
        setup_file=setup,
        grade="confirmed",
        set_day_default=True,
        day_grade_still="Dec 23 base",
    )
    project = resolve.projects["P"]
    prior = load_setup(setup, project.GetUniqueId())
    second = replace(_local_recording(tmp_path, "b"), width=1920, height=1080)
    project.media = ("1920x1080", second.frames)
    ingest = partial(
        ps.build_source,
        resolve,
        second,
        project_name="P",
        existing_project=True,
        setup_file=setup,
        shoot_day=DAY,
    )
    with pytest.raises(SetupError, match="different recording or edit geometry"):
        ingest()
    assert len(project.timelines) == 2

    result = ingest(fresh_setup=True)
    assert result.setup is not None
    assert result.setup["day"] == DAY
    assert result.setup["framings"] == Framings.neutral(1.0).properties()
    assert not result.setup["framing_default"]
    assert result.setup["grade"] == "pending"
    assert result.setup["grade_reference"] is None
    saved = load_setup(setup, project.GetUniqueId())
    assert saved["days"] == prior["days"]
    assert saved["recordings"]["a"] == prior["recordings"]["a"]
