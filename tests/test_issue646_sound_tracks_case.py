"""The #646 check A script, without Resolve."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/issue646_sound_tracks_case.py"


@pytest.fixture(scope="module")
def case() -> Any:
    spec = importlib.util.spec_from_file_location(SCRIPT.stem, SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _Item:
    def __init__(
        self, media: Path, start: int, end: int, source: int = 0, **sound: Any
    ) -> None:
        self.media, self.start, self.end, self.source = media, start, end, source
        self.level = {"AudioVolumeEnabled": True, "AudioVolume": sound.get("gain", 0)}
        self.fades = {"FadeIn": sound.get("fi", 0), "FadeOut": sound.get("fo", 0)}
        self.linked: list[Any] = []

    def GetMediaPoolItem(self) -> Any:
        return self

    def GetClipProperty(self, _name: str) -> str:
        return str(self.media)

    def GetStart(self, _exact: bool) -> float:
        return float(self.start)

    def GetDuration(self, _exact: bool) -> float:
        return float(self.end - self.start)

    def GetSourceStartFrame(self) -> int:
        return self.source

    def GetSourceEndFrame(self) -> int:
        return self.source + self.end - self.start

    def GetSourceStartTime(self) -> float:
        return self.source / 24

    def GetSourceEndTime(self) -> float:
        return (self.source + self.end - self.start) / 24

    def GetProperties(self) -> dict[str, Any]:
        return self.level

    def GetFades(self) -> dict[str, int]:
        return self.fades

    def GetLinkedItems(self) -> list[Any]:
        return self.linked


class _Timeline:
    def __init__(self, case: Any, root: Path) -> None:
        media = root / "media"
        media.mkdir()
        self.tracks: dict[tuple[str, int], list[_Item]] = {}
        self.sounds: dict[str, _Item] = {}
        for name, (lane, start, end, source, gain, fi, fo) in case.EXPECTED.items():
            wav = media / f"{name}.wav"
            wav.write_text(name)
            item = _Item(wav, start, end, source, gain=gain, fi=fi, fo=fo)
            self.sounds[name] = item
            self.tracks.setdefault(("audio", lane), []).append(item)
        for position, label in enumerate("ABCD"):
            wav = media / f"narration-{label}.wav"
            wav.write_text(label)
            clip = _Item(wav, position * 72, position * 72 + 72)
            self.tracks.setdefault(("audio", 1), []).append(clip)
            self.tracks.setdefault(("video", 1), []).append(clip)
        self.markers = {float(f): {"name": n} for f, n in case.MARKERS.items()}

    def GetTrackCount(self, kind: str) -> int:
        return 8 if kind == "audio" else 4

    def GetItemListInTrack(self, kind: str, index: int) -> list[_Item]:
        return self.tracks.get((kind, index), [])

    def GetMarkers(self) -> dict[float, dict[str, str]]:
        return self.markers


def test_check_a_accepts_only_the_planned_timeline(case: Any, tmp_path: Path) -> None:
    timeline = _Timeline(case, tmp_path)
    readings, wrong = case.compare_timeline(timeline, tmp_path)
    assert wrong == [] and len(readings) == 5
    music, clip = timeline.sounds["music"], timeline.sounds["logged-clip"]
    for item, attribute, value, label in (
        (music, "start", 12.25, "music start"),
        (music, "source", 23, "music source start"),
        (music, "fades", {"FadeIn": 6, "FadeOut": 24}, "music fade in"),
        (clip, "level", {"AudioVolumeEnabled": True, "AudioVolume": 0}, "clip level"),
        (clip, "linked", [object()], "logged-clip linked clips"),
        (clip, "media", music.media, "logged-clip media"),
    ):
        original = getattr(item, attribute)
        setattr(item, attribute, value)
        _, wrong = case.compare_timeline(timeline, tmp_path)
        assert any(label in line for line in wrong), label
        setattr(item, attribute, original)
    # A cue on the wrong track fails on both tracks.
    timeline.tracks[("audio", 6)] = timeline.tracks.pop(("audio", 7))
    _, wrong = case.compare_timeline(timeline, tmp_path)
    assert any("A7 clip count" in line for line in wrong)


@pytest.mark.slow
def test_overlap_check_puts_the_second_music_on_an_added_track(
    case: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#1194: `package_only` refuses unless every sound is where EXPECTED says."""
    monkeypatch.setattr(case, "EXPECTED", dict(case.EXPECTED))
    case.use_overlap()
    root = tmp_path / "overlap"
    root.mkdir()
    case.prepare(root)
    package = case.package_only(root)
    assert {"id": "sound-a7", "kind": "audio", "index": 7, "name": "A7 Sound"} in (
        package.view["tracks"]
    )


@pytest.mark.slow
def test_check_a_package_matches_its_plan_without_resolve(
    case: Any, tmp_path: Path
) -> None:
    root = tmp_path / "check-a"
    root.mkdir()
    case.prepare(root)
    package = case.package_only(root)
    assert {marker["frame"]: marker["name"] for marker in package.view["markers"]} == (
        case.MARKERS
    )
