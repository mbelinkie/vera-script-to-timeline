"""Pairing separate sound with its picture (#1957). Synthetic media only."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
import pytest
from vera_timeline_agent.presenter_pairing import (
    ClipPairing,
    describe,
    main,
    nudge,
    pair_clip,
    pair_files,
    use_camera_sound,
)
from vera_timeline_agent.presenter_sync import Samples
from vera_timeline_agent.presenter_takes import RATE, write_wav

FPS = (30000, 1001)


def _performance(seconds: float, seed: int = 1) -> Samples:
    """Noise in bursts, like speech with pauses; never periodic."""
    rng = np.random.default_rng(seed)
    sound = rng.standard_normal(round(seconds * RATE))
    envelope = np.repeat(rng.random(round(seconds * 4)) > 0.4, RATE // 4)
    return (sound * envelope[: len(sound)] * 0.2).astype(np.float32)


def _heard(sound: Samples, seed: int) -> Samples:
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal(len(sound)) * 0.05
    return (sound * 0.7 + noise).astype(np.float32)


def _part(sound: Samples, start: float, seconds: float) -> Samples:
    return sound[round(start * RATE) : round((start + seconds) * RATE)]


def _pair(camera: Samples, **sounds: Samples) -> ClipPairing:
    return pair_clip("clip", FPS, [camera], sounds)


def _drifting(sound: Samples, speed: float) -> Samples:
    positions = np.arange(0, len(sound) - 1, speed)
    moved = np.interp(positions, np.arange(len(sound)), sound)
    return np.asarray(moved, dtype=np.float32)


def test_one_long_sound_file_serves_two_clips() -> None:
    day = _performance(100)
    sounds = {"other": _performance(40, seed=9), "long": _heard(day, 2)}
    for start, seed in ((8.25, 3), (61.5, 4)):
        camera = _heard(_part(day, start, 25), seed)
        found = pair_clip("clip", FPS, [camera], sounds)
        assert found.state == "paired"
        assert found.chosen is not None and found.chosen.sound == "long"
        assert found.offset_s == pytest.approx(start, abs=2 / RATE)
        assert found.chosen.covers == pytest.approx((0, 25))
        assert [c.sound for c in found.checks] == ["long", "other"]


def test_a_wrong_file_is_check_sync() -> None:
    found = _pair(_performance(20), wrong=_performance(24, seed=9))
    assert found.state == "unsure"
    assert found.chosen is not None and found.chosen.problem == "no-clear-match"
    assert "check sync" in describe(found)


def test_a_track_too_quiet_to_hear_is_check_sync() -> None:
    performance = _performance(30)
    hiss = np.random.default_rng(5).standard_normal(len(performance)) * 0.01
    quiet = (performance * 0.0005 + hiss).astype(np.float32)
    assert _pair(_heard(performance, 2), quiet=quiet).state == "unsure"
    silent = _pair(_heard(performance, 2), silent=np.zeros_like(performance))
    assert silent.state == "unsure"
    assert silent.offset_s is None


def test_a_drifting_file_is_check_sync_with_a_starting_offset() -> None:
    # Mostly low frequencies, as a voice is, so each short stretch still matches.
    smooth = np.ones(40) / np.sqrt(40)
    performance = np.convolve(_performance(60), smooth, "same").astype(np.float32)
    camera = _heard(performance, 2)
    found = _pair(camera, drifts=_drifting(performance, 1.00035))  # 21 ms over 60 s
    assert found.state == "unsure"
    assert found.chosen is not None and found.chosen.problem == "drift"
    assert found.offset_s == pytest.approx(0, abs=0.04)
    # Drift too strong to match at all is still an answer, not an error.
    assert _pair(camera, drifts=_drifting(performance, 1.003)).state == "unsure"


def test_a_clear_match_wins_over_a_drifting_one() -> None:
    performance = _performance(60)
    found = _pair(
        _heard(performance, 2),
        drifts=_drifting(performance, 1.00035),
        good=_heard(performance, 3),
    )
    assert found.state == "paired"
    assert found.chosen is not None and found.chosen.sound == "good"


def test_the_sound_file_covering_most_of_the_clip_is_chosen() -> None:
    performance = _performance(60)
    found = _pair(
        _heard(performance, 2),
        clean_but_short=_part(performance, 0, 25),
        noisier_but_whole=_heard(performance, 3),
    )
    assert [c.sound for c in found.checks] == ["noisier_but_whole", "clean_but_short"]
    assert all(c.problem is None for c in found.checks)


def test_any_camera_track_can_make_the_match() -> None:
    performance = _performance(30)
    tracks = [np.zeros_like(performance), _heard(performance, 2)]
    found = pair_clip("clip", FPS, tracks, {"sound": _heard(performance, 3)})
    assert found.state == "paired"


def test_no_separate_sound_is_unpaired_and_no_camera_sound_is_unsure() -> None:
    performance = _performance(20)
    assert pair_clip("clip", FPS, [performance], {}).state == "unpaired"
    assert pair_clip("clip", FPS, [], {"sound": performance}).state == "unsure"


def test_nudging_moves_the_sound_by_whole_frames_and_keeps_the_measurement() -> None:
    performance = _performance(30)
    found = _pair(_heard(_part(performance, 4, 20), 2), sound=_heard(performance, 3))
    assert found.offset_s is not None and found.chosen is not None
    later = nudge(nudge(found, 3), -1)
    assert later.nudge_frames == 2
    # Sound that plays later is read from earlier in its file.
    assert later.offset_s == pytest.approx(found.offset_s - 2 * 1001 / 30000)
    assert later.chosen == found.chosen
    assert nudge(later, -2) == found


def test_camera_sound_can_be_chosen_and_undone() -> None:
    performance = _performance(20)
    found = nudge(_pair(_heard(performance, 2), sound=_heard(performance, 3)), 1)
    camera = use_camera_sound(found)
    assert camera.offset_s is None
    assert "camera sound" in describe(camera)
    assert use_camera_sound(camera, False) == found


def test_there_must_be_a_separate_sound_to_nudge() -> None:
    with pytest.raises(ValueError, match="no separate sound"):
        nudge(pair_clip("clip", FPS, [], {}), 1)


def _clip(path: Path, tracks: list[Samples]) -> None:
    command = ["ffmpeg", "-v", "error", "-f", "lavfi"]
    command += ["-i", "testsrc=size=64x36:rate=30000/1001:duration=20"]
    maps = ["-map", "0:v"]
    for n, track in enumerate(tracks, 1):
        wav = path.with_suffix(f".{n}.tmp.wav")
        write_wav(wav, track)
        command += ["-i", str(wav)]
        maps += ["-map", f"{n}:a"]
    command += [*maps, "-c:v", "mpeg4", "-c:a", "pcm_s16le", str(path)]
    subprocess.run(command, check=True)


@pytest.mark.slow
def test_mixed_files_with_unrelated_names(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    day = _performance(70)
    first, second = tmp_path / "C0001.mov", tmp_path / "holiday.mov"
    mute, long = tmp_path / "mute.mov", tmp_path / "ZOOM0007.wav"
    spare, broken = tmp_path / "spare.wav", tmp_path / "notes.mov"
    _clip(first, [_heard(_part(day, 5, 20), 2)])
    _clip(second, [np.zeros(20 * RATE, np.float32), _heard(_part(day, 40.5, 20), 3)])
    _clip(mute, [])
    write_wav(long, _heard(day, 4))
    write_wav(spare, _performance(20, seed=9))
    broken.write_text("not a recording")

    files = [spare, second, broken, long, mute, first, first]
    result = pair_files(files)
    clips = {c.clip: c for c in result.clips}
    assert list(clips) == [str(second), str(mute), str(first)]
    for path, start in ((first, 5), (second, 40.5)):
        found = clips[str(path)]
        assert found.state == "paired"
        assert found.fps == FPS
        assert found.chosen is not None and found.chosen.sound == str(long)
        assert found.offset_s == pytest.approx(start, abs=0.001)
    assert clips[str(mute)].state == "unsure"
    assert result.unused_sounds == (str(spare),)
    assert [f.path for f in result.unreadable] == [broken]

    assert pair_files([first]).clips[0].state == "unpaired"

    assert main([str(f) for f in files]) == 0
    printed = capsys.readouterr().out
    assert f"{first}: paired with {long}" in printed
    assert f"{mute}: check sync" in printed
    assert f"{broken}: can't read" in printed
