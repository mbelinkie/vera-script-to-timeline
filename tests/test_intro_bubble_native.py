"""#2559: the Intro's bubble in Resolve, against a stand-in for its scripting."""

from __future__ import annotations

from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from test_workflow_v2 import _issue769_run, _issue769_two_sided
from vera_timeline_agent import workflow_v2
from vera_timeline_agent.intro_bubble_native import (
    BubbleShot,
    IntroBubbleError,
    bubble_problem,
    create_bubble_timeline,
    require_fonts,
    require_installed_title,
)
from vera_timeline_agent.transition_delivery_v2 import QUALIFIED_SWISH

TITLE = "Made-up Bubble"
SETTING = """
Loader { Filename = "Templates:/Edit/Titles/Show/frame.png", }
TextPlus { Font = Input { Value = "Made-up Sans", }, }
"""


class _Tool:
    def __init__(self) -> None:
        self.values: dict[str, Any] = {}

    def SetInput(self, name: str, value: Any) -> None:
        self.values[name] = value

    def GetInput(self, name: str) -> Any:
        return self.values.get(name)


class _Item:
    def __init__(self, name: str, frames: int, media: Any = None) -> None:
        self.name, self.frames, self.media = name, frames, media
        self.tools = {
            key: _Tool() for key in ("PhotoLoader", "PhotoAdjust", "PhotoBoost")
        }

    def GetName(self) -> str:
        return self.name

    def GetStart(self, _: bool = False) -> int:
        return 0

    def GetDuration(self, _: bool = False) -> int:
        return self.frames

    def GetSourceStartFrame(self) -> int:
        return 0

    def GetMediaPoolItem(self) -> Any:
        return self.media

    def GetFusionCompCount(self) -> int:
        return 1

    def GetFusionCompByIndex(self, _: int) -> Any:
        return SimpleNamespace(FindTool=self.tools.get)


class _Resolve:
    """Titles land on V1, and a track can be slid in below, as measured on 21.2.1."""

    def __init__(self, title_frames: int = 150) -> None:
        self.tracks: list[list[_Item]] = [[]]
        self.settings: dict[str, str] = {}
        self.title_frames = title_frames
        self.media = SimpleNamespace(GetMediaId=lambda: "animation")

    def OpenPage(self, _: str) -> bool:
        return True

    def CreateEmptyTimeline(self, _: str) -> Any:
        return self

    def SetCurrentTimeline(self, _: Any) -> bool:
        return True

    def SetSetting(self, key: str, value: str) -> bool:
        self.settings[key] = value
        return True

    def GetSetting(self, key: str) -> str:
        return self.settings[key]

    def SetStartTimecode(self, _: str) -> bool:
        return True

    def InsertFusionTitleIntoTimeline(self, name: str) -> _Item:
        self.tracks[0].append(_Item(name, self.title_frames))
        return self.tracks[0][-1]

    def AddTrack(self, _: str, options: dict[str, int]) -> bool:
        self.tracks.insert(options["index"] - 1, [])
        return True

    def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[_Item]:
        info = infos[0]
        item = _Item("animation", info["endFrame"], info["mediaPoolItem"])
        self.tracks[info["trackIndex"] - 1].append(item)
        return [item]

    def GetTrackCount(self, _: str) -> int:
        return len(self.tracks)

    def GetItemListInTrack(self, _: str, index: int) -> list[_Item]:
        return self.tracks[index - 1]


def _shot(tmp_path: Path) -> BubbleShot:
    values = {
        "title": TITLE,
        "size": 1.2,
        "centerX": 0.6,
        "centerY": 0.7,
        "angle": -15,
        "photoBoost": 0.4,
    }
    animation, picture = tmp_path / "animation.mov", tmp_path / "picture.png"
    return BubbleShot("event", "src", values, animation, picture, Fraction(30), 161)


def test_the_bubble_sits_over_its_animation_at_the_animations_rate(
    tmp_path: Path,
) -> None:
    fake, shot = _Resolve(), _shot(tmp_path)
    needed = shot.source_frames(95 + 3, Fraction(24))
    assert needed == 123
    create_bubble_timeline(fake, fake, fake, fake.media, shot, needed)
    under, over = fake.tracks
    assert (under[0].name, under[0].frames, over[0].name) == ("animation", 150, TITLE)
    assert fake.settings["timelineFrameRate"] == "30"
    assert over[0].tools["PhotoLoader"].values == {"Clip": str(shot.picture)}
    assert over[0].tools["PhotoAdjust"].values == {
        "Size": 1.2,
        "Center": {1: 0.6, 2: 0.7},
        "Angle": -15,
    }
    assert over[0].tools["PhotoBoost"].values == {"Blend": 0.4}


def test_a_title_too_short_for_the_shot_stops_the_build(tmp_path: Path) -> None:
    fake = _Resolve(title_frames=100)
    with pytest.raises(IntroBubbleError, match=r"lasts 100 frames\. .* needs 123"):
        create_bubble_timeline(fake, fake, fake, fake.media, _shot(tmp_path), 123)


def _picture(fake: _Resolve) -> None:
    fake.tracks[1][0].tools["PhotoLoader"].values["Clip"] = "/another.png"


def _place(fake: _Resolve) -> None:
    fake.tracks[1][0].tools["PhotoAdjust"].values["Size"] = 1.0


def _media(fake: _Resolve) -> None:
    fake.tracks[0][0].media = SimpleNamespace(GetMediaId=lambda: "another")


def _title(fake: _Resolve) -> None:
    fake.tracks[1][0].name = "Text+"


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        (_picture, "intro-picture"),
        (_place, "intro-picture-place"),
        (_media, "intro-animation"),
        (_title, "intro-title"),
        (lambda fake: fake.tracks.append([]), "intro-layers"),
        (
            lambda fake: fake.settings.update(timelineFrameRate="24"),
            "intro-frame-rate",
        ),
    ],
)
def test_reading_back_names_what_differs(
    tmp_path: Path, change: Callable[[_Resolve], None], problem: str
) -> None:
    fake, shot = _Resolve(), _shot(tmp_path)
    create_bubble_timeline(fake, fake, fake, fake.media, shot, 123)
    assert bubble_problem(fake, "animation", shot, 123) is None
    change(fake)
    assert bubble_problem(fake, "animation", shot, 123) == problem


def test_a_missing_title_title_file_or_font_is_named(tmp_path: Path) -> None:
    titles = tmp_path / "Edit/Titles/Show"
    titles.mkdir(parents=True)
    with pytest.raises(IntroBubbleError, match=f'title "{TITLE}" is missing. Install'):
        require_installed_title(TITLE, [tmp_path])
    (titles / f"{TITLE}.setting").write_text(SETTING)
    with pytest.raises(IntroBubbleError, match=r"missing its file frame\.png"):
        require_installed_title(TITLE, [tmp_path])
    (titles / "frame.png").touch()
    fonts = require_installed_title(TITLE, [tmp_path])
    assert fonts == ["Made-up Sans"]

    def resolve(*names: str) -> Any:
        manager = SimpleNamespace(GetFontList=lambda: dict.fromkeys(names))
        return SimpleNamespace(Fusion=lambda: SimpleNamespace(FontManager=manager))

    require_fonts(resolve("Made-up Sans"), TITLE, fonts)
    with pytest.raises(IntroBubbleError, match='font "Made-up Sans"'):
        require_fonts(resolve("Other"), TITLE, fonts)


def _with_outro(package: workflow_v2.VerifiedPackageV2) -> None:
    package.intro_outro["items"] = [{"kind": "outro"}]


def test_only_the_measured_studio_builds_an_intro_or_outro(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result, _ = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.2.1", "7"),
        [],
        action="preflight",
        configure_package=_with_outro,
    )
    assert result["status"] == "preflight_passed"
    result, _ = _issue769_run(
        tmp_path / "older",
        monkeypatch,
        ("21.2.0", "6"),
        [],
        configure_package=_with_outro,
    )
    assert result["status"] == "stopped_safely"
    assert "VERA accepts Resolve Studio 21.2.1 build 7" in result["refusal"]


def test_an_intro_or_outro_needs_a_new_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result, _ = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.2.1", "7"),
        [],
        existing_project="Review Project",
        configure_package=_with_outro,
    )
    assert result["refusal"] == workflow_v2.INTRO_OUTRO_REFUSAL
    assert result["partialTargetRetained"] is False


@pytest.mark.parametrize("moving", [False, True])
def test_a_swish_and_music_build_together_but_not_with_a_moving_still(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, moving: bool
) -> None:
    def add_music(package: workflow_v2.VerifiedPackageV2) -> None:
        first = package.view["events"][0]
        package.view["events"].append({**first, "id": "music", "kind": "music"})
        if moving:
            picture = {"kind": "still_frame", "framingPolicy": "contain"}
            package.view["events"][0]["pictureTreatment"] = {
                **picture,
                "imageMotion": {"mode": "native_dynamic_zoom"},
            }

    plan = {
        **_issue769_two_sided(boundary=72, duration=16),
        "effectIdentity": QUALIFIED_SWISH,
    }
    result, _ = _issue769_run(
        tmp_path,
        monkeypatch,
        ("21.2.1", "7"),
        [plan],
        action="preflight",
        configure_package=add_music,
    )
    if moving:
        assert "cannot mix with whole-timeline OTIO import" in result["refusal"]
    else:
        assert result["status"] == "preflight_passed", result
        assert result["nativeOtioMotionRoute"] is False


@pytest.mark.parametrize(
    ("start", "end", "found"),
    [(0, 119, []), (0, 118, []), (1, 119, ["event-source-range"])],
)
def test_the_placed_first_shot_plays_the_whole_animation(
    tmp_path: Path, start: int, end: int, found: list[str]
) -> None:
    fake, shot = _Resolve(), _shot(tmp_path)
    create_bubble_timeline(fake, fake, fake, fake.media, shot, 119)
    fake.GetUniqueId = lambda: "own"  # type: ignore[attr-defined]
    adapter = workflow_v2.PublicResolveAdapter(object())
    adapter._bubble = shot
    adapter._bubble_media_id = "animation"
    adapter._bubble_timeline_ids = ("own", "clip")
    adapter._v2_timeline = {"frameRate": {"numerator": 24, "denominator": 1}}
    adapter._v2_view_events = ({"id": "event", "recordRange": {"durationFrames": 95}},)
    adapter.project = SimpleNamespace(
        GetTimelineCount=lambda: 1, GetTimelineByIndex=lambda _: fake
    )
    item = SimpleNamespace(
        GetDuration=lambda _: 95,
        GetSourceStartFrame=lambda: start,
        GetSourceEndFrame=lambda: end,
    )
    assert adapter._bubble_discrepancies(item) == found
    fake.tracks[1][0].name = "Text+"
    assert "intro-title" in adapter._bubble_discrepancies(item)
