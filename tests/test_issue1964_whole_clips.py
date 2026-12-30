"""Whole Research cuts, and cuts with their sound on, build in sync (#1964)."""

from __future__ import annotations

import json
import math
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest
from test_issue1962_early_sound import (
    NTSC,
    Case,
    _assert_sync,
    _case,
    _compile,
    _package,
    _prepare,
    _run,
)
from vera_timeline_agent import v2_package
from vera_timeline_agent.media_preparation import (
    MediaPreparationError,
    MediaTools,
    inspect_media,
)
from vera_timeline_agent.media_preparation_support import sound_ends_too_early
from vera_timeline_agent.source_audio_endpoint import endpoint_plan

Json = dict[str, Any]
FILM, PAL = Fraction(24), Fraction(25)
VIDEO, THIRTY = Fraction(30000, 1001), Fraction(30)
# (source rate, sound rate, start ms, length ms, selected frames). The lengths leave
# the last picture almost a whole frame past the sound, the worst case at each rate.
CASES = [
    (NTSC, 48000, 1010, 2044, None),
    (NTSC, 44100, 300, 2044, None),
    (FILM, 48000, 77, 2042, None),
    (FILM, 44100, 1234, 2042, None),
    (PAL, 48000, 7, 2001, None),
    (PAL, 44100, 1239, 2001, None),
    (VIDEO, 48000, 40, 2036, None),
    (VIDEO, 44100, 1001, 2036, None),
    (THIRTY, 48000, 1250, 2034, None),
    (THIRTY, 44100, 7, 2034, None),
    # 59 frames at 29.97 are 47.2 timeline frames: the sound ends 0.8 short of 48.
    (VIDEO, 48000, 40, 2036, (0, 59)),
    # Starting inside the cut, where 44.1 kHz samples miss the 48 kHz sidecar's edge.
    (PAL, 44100, 7, 2001, (5, 42)),
    # Exactly 44 timeline frames, which 44.1 kHz rounding used to push into a 45th.
    (VIDEO, 44100, 40, 2036, (3, 58)),
]


def _pcm24(path: Path, *filters: str) -> bytes:
    return _run(
        *("ffmpeg", "-v", "error", "-nostdin", "-i", path, "-map", "0:a:0"),
        *(filters or ("-af", "aresample=48000:async=0")),
        *("-c:a", "pcm_s24le", "-f", "s24le", "-"),
    )


def assert_exact_sound(case: Case, prepared: Path, build: Path) -> int:
    """The delivered sound is the cut's own samples, then only silence.

    Returns how many silent samples were added after the cut's last sound.
    """
    manifest = _compile(prepared)["manifest"]
    [event] = [e for e in manifest["events"] if e["kind"] == "source_audio"]
    [delivered_path] = (build.parents[1] / "Media").rglob(f"{event['eventId']}.wav")
    delivered = _pcm24(delivered_path)
    timing = json.loads(case.script.read_bytes())["activeDraft"]["blocks"][0][
        "visualOnlyTiming"
    ]["selectedSourceRange"]
    rate = case.media.rate
    start = case.lead + timing["startFrame"] / rate
    end = start + timing["durationFrames"] / rate
    first, exclusive = math.ceil(start * 48000), math.ceil(end * 48000)
    expected = _pcm24(case.cut)[first * 3 : exclusive * 3]
    record = event["recordRange"]
    assert len(delivered) == (record["endFrame"] - record["startFrame"]) * 2002 * 3
    assert len(delivered) - (exclusive - first) * 3 < 2002 * 3
    assert any(expected)
    assert delivered[: len(expected)] == expected
    assert not any(delivered[len(expected) :])
    return (len(delivered) - len(expected)) // 3


def _receipt(prepared: Path) -> Json:
    paths = json.loads((prepared / "preparation-paths.json").read_bytes())
    [path] = paths.values()
    receipt: Json = json.loads(Path(path).read_bytes())
    return receipt


@pytest.mark.slow
@pytest.mark.parametrize(("rate", "sound", "start", "length", "selection"), CASES)
def test_cut_builds_with_its_own_sound_then_silence(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    rate: Fraction,
    sound: int,
    start: int,
    length: int,
    selection: tuple[int, int] | None,
) -> None:
    case = _case(
        tmp_path / "case",
        rate,
        start,
        sample_rate=sound,
        selection=selection,
        duration_ms=length,
    )
    prepared = _prepare(case, monkeypatch)
    build = _package(prepared, tmp_path)
    _assert_sync(case, build)
    silence = assert_exact_sound(case, prepared, build)
    tail = _receipt(prepared)["audio"].get("silentTailSamples", 0)
    assert 0 <= tail <= silence
    assert (tail > 0) is (selection is None)
    assert tail <= 48000 / rate


@pytest.mark.slow
def test_whole_cut_builds_with_its_sound_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, PAL, 7, duration_ms=2001, audio_policy="mute")
    prepared = _prepare(case, monkeypatch)
    manifest = _compile(prepared)["manifest"]
    assert not [e for e in manifest["events"] if e["kind"] == "source_audio"]
    _package(prepared, tmp_path)


@pytest.mark.slow
def test_sound_cut_short_is_refused_by_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path / "short", PAL, 0, "-af", "atrim=end=1.9")
    with pytest.raises(MediaPreparationError, match="source_shortage"):
        _prepare(case, monkeypatch)
    # Selecting only the start of that file still works, as it did before.
    case = _case(tmp_path / "start", PAL, 0, "-af", "atrim=end=1.9", selection=(0, 40))
    _prepare(case, monkeypatch)


@pytest.mark.slow
def test_selection_after_the_sound_ends_is_refused_by_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path / "probe", PAL, 0, "-c:a", "pcm_s16le", "-f", "mov")
    frames = len(case.media.video_frames)
    # Sound ends exactly where the last picture starts: one whole frame of silence.
    end = f"atrim=end={(frames - 1) / 25}"
    extra = ("-c:a", "pcm_s16le", "-f", "mov", "-af", end)
    case = _case(tmp_path / "all", PAL, 0, *extra)
    assert _receipt(_prepare(case, monkeypatch))["audio"]["silentTailSamples"] == 1920
    last = (frames - 1, frames)
    case = _case(tmp_path / "last", PAL, 0, *extra, selection=last)
    with pytest.raises(MediaPreparationError, match="source_shortage"):
        _prepare(case, monkeypatch)


@pytest.mark.slow
def test_cut_without_sound_is_refused_by_name(tmp_path: Path) -> None:
    case = _case(tmp_path, PAL, 0)
    silent = tmp_path / "silent.mp4"
    _run("ffmpeg", "-v", "error", "-i", case.cut, "-an", "-c", "copy", silent)
    with pytest.raises(MediaPreparationError, match="ambiguous_streams"):
        inspect_media(
            silent, video_stream_index=0, audio_stream_index=1, tools=MediaTools()
        )


@pytest.mark.slow
def test_package_checks_the_silent_ending_itself(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, PAL, 7, duration_ms=2001)
    prepared = _prepare(case, monkeypatch)
    samples = v2_package._source_sound_samples
    for change, message in ((-1, "silent ending differs"), (-4800, "sound ends more")):
        monkeypatch.setattr(
            v2_package,
            "_source_sound_samples",
            lambda *args, change=change: samples(*args) + change,
        )
        with pytest.raises(v2_package.V2PackageError, match=message):
            _package(prepared, tmp_path / f"refused{change}")


def test_limit_is_one_source_frame() -> None:
    end = Fraction(2)
    assert not sound_ends_too_early(end, end - Fraction(1, 25), PAL)
    assert sound_ends_too_early(end, end - Fraction(1, 25) - Fraction(1, 48000), PAL)


def _plan(
    start: int, end: int, frames: int, receipt: Json, sound: int = 44100
) -> tuple[int, int, int] | None:
    mapping = {"sourceAudioStreamMappings": [{"sampleRate": sound}]}
    return endpoint_plan(
        {
            "audio": {"sampleRange": {"startFrame": start, "endFrame": end}},
            "sourceTimeMapping": {"sourceFrameMap": mapping},
            "recordRange": {"startFrame": 0, "endFrame": frames},
        },
        receipt,
        NTSC,
    )


def _receipt_441(start: Fraction, end: Fraction) -> Json:
    first, exclusive = math.ceil(start * 48000), math.ceil(end * 48000)
    offset = Fraction(first, 48000) - start
    return {
        "sourceFirstSample": math.ceil(start * 44100),
        "sourceExclusiveSample": math.ceil(end * 44100),
        "resampledFirstSample": first,
        "resampledExclusiveSample": exclusive,
        "decodedSamples": exclusive - first,
        "boundaryOffset": {
            "numerator": offset.numerator,
            "denominator": offset.denominator,
        },
        "channels": 1,
    }


def test_44100_sound_uses_exact_sidecar_edges() -> None:
    start = Fraction(1, 7)
    receipt = _receipt_441(start, start + 50 / NTSC)
    whole = receipt["sourceFirstSample"], receipt["sourceExclusiveSample"]
    assert _plan(*whole, 50, receipt) == (0, 50 * 2002, 50 * 2002)
    # Two frames of handle on each side: the event covers frames 2 to 48.
    inner = [math.ceil((start + frame / NTSC) * 44100) for frame in (2, 48)]
    assert _plan(inner[0], inner[1], 46, receipt) == (4004, 48 * 2002, 46 * 2002)
    for change in (-1, 1):
        with pytest.raises(ValueError, match="fractional source audio start"):
            _plan(inner[0] + change, inner[1], 46, receipt)
        with pytest.raises(ValueError, match="fractional source audio end"):
            _plan(inner[0], inner[1] + change, 46, receipt)


def test_ending_may_be_silent_for_up_to_one_timeline_frame() -> None:
    # 59 frames at 29.97 fps: 1602 of the last timeline frame's 2002 samples.
    end = math.ceil(59 / VIDEO * 48000)
    receipt = {
        "sourceFirstSample": 0,
        "sourceExclusiveSample": end,
        "resampledFirstSample": 0,
        "decodedSamples": end,
        "channels": 1,
    }
    assert _plan(0, end, 48, receipt, 48000) == (0, end, 48 * 2002)
    with pytest.raises(ValueError, match="does not round"):
        _plan(0, end, 49, receipt, 48000)
