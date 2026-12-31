"""Pairing separate sound with its picture (#1957). Synthetic media only."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
import pytest
from vera_timeline_agent import presenter_pairing
from vera_timeline_agent.presenter_pairing import (
    ClipPairing,
    SoundCheck,
    describe,
    main,
    nudge,
    pair_clip,
    pair_files,
    use_camera_sound,
)
from vera_timeline_agent.presenter_sync import Samples
from vera_timeline_agent.presenter_takes import RATE, TakesError, write_wav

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


@pytest.mark.parametrize("reverse", [False, True])
def test_equal_sound_evidence_never_chooses_first(
    monkeypatch: pytest.MonkeyPatch, reverse: bool
) -> None:
    offsets = {"left.wav": 4.0, "right.wav": 5.0}
    names = list(offsets)
    if reverse:
        names.reverse()
    samples = np.zeros(1, dtype=np.float32)

    def compare(track: Samples, name: str, sound: Samples, rate: int) -> SoundCheck:
        # Peak ratios differ: they establish a clear within-file match, not
        # a preference between otherwise equally supported files.
        return SoundCheck(
            name,
            offsets[name],
            (0.0, 25.0),
            offsets[name] * 2,
            0.918,
            None,
            "",
            25.0,
            31.0,
        )

    monkeypatch.setattr(presenter_pairing, "_compare", compare)
    found = pair_clip("clip", FPS, [samples], dict.fromkeys(names, samples))
    assert found.state == "unsure"
    assert found.chosen is None
    assert found.offset_s is None and found.covers is None
    assert {c.sound: c.offset_s for c in found.checks} == offsets
    assert all(c.problem is None and c.covers == (0.0, 25.0) for c in found.checks)
    assert (
        describe(found) == "clip: check sync. Multiple sound files match equally well."
    )
    with pytest.raises(ValueError, match="no separate sound"):
        nudge(found, 1)
    camera = use_camera_sound(found)
    assert describe(camera) == "clip: camera sound."
    assert use_camera_sound(camera, False) == found


def test_unique_best_sound_wins_over_tied_runners_up_and_duplicate_tracks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    samples = np.zeros(1, dtype=np.float32)
    scores = {"left": 0.8, "right": 0.8, "winner": 0.9, "short": 1.0}

    def compare(track: Samples, name: str, sound: Samples, rate: int) -> SoundCheck:
        coverage = (0.0, 20.0 if name == "short" else 25.0)
        return SoundCheck(name, 4.0, coverage, 8.0, scores[name], None, "", 25.0, 31.0)

    monkeypatch.setattr(presenter_pairing, "_compare", compare)
    found = pair_clip("clip", FPS, [samples, samples], dict.fromkeys(scores, samples))
    assert found.state == "paired"
    assert found.chosen is not None and found.chosen.sound == "winner"
    assert found.offset_s == 4.0
    assert found.covers == (0.0, 25.0)
    assert [c.sound for c in found.checks] == ["winner", "left", "right", "short"]


def test_equally_refused_files_keep_the_existing_diagnostic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    samples = np.zeros(1, dtype=np.float32)

    def compare(track: Samples, name: str, sound: Samples, rate: int) -> SoundCheck:
        return SoundCheck(
            name, 4.0, None, 2.0, 0.0, "no-clear-match", "No clear match."
        )

    monkeypatch.setattr(presenter_pairing, "_compare", compare)
    found = pair_clip("clip", FPS, [samples], {"left": samples, "right": samples})
    assert found.state == "unsure"
    assert found.chosen is not None and found.chosen.problem == "no-clear-match"
    assert describe(found) == "clip: check sync. No clear match."


def test_ambiguous_sound_is_unused_unless_another_clip_pairs_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    samples = np.zeros(1, dtype=np.float32)
    unique = np.ones(1, dtype=np.float32)

    def decode(path: Path, track: int = 0) -> Samples:
        return unique if path.name == "unique.mov" else samples

    def compare(track: Samples, name: str, sound: Samples, rate: int) -> SoundCheck:
        score = 0.9 if track is unique and name == "left.wav" else 0.8
        return SoundCheck(name, 4.0, (0.0, 25.0), 8.0, score, None, "", 25.0, 31.0)

    monkeypatch.setattr(presenter_pairing, "decode_audio", decode)
    monkeypatch.setattr(
        presenter_pairing, "_streams", lambda p: (p.suffix == ".mov", 1)
    )
    monkeypatch.setattr(presenter_pairing, "probe_video", lambda p: (25.0, [*FPS]))
    monkeypatch.setattr(presenter_pairing, "_compare", compare)
    result = pair_files(
        [Path(p) for p in ("ambiguous.mov", "left.wav", "right.wav", "unique.mov")]
    )
    ambiguous, paired = result.clips
    assert ambiguous.state == "unsure" and ambiguous.chosen is None
    assert paired.state == "paired"
    assert paired.chosen is not None and paired.chosen.sound == "left.wav"
    assert result.unused_sounds == ("right.wav",)
    assert result.unreadable == ()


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


def _fake_files(
    monkeypatch: pytest.MonkeyPatch, tracks: list[Samples | None], sound: Samples
) -> None:
    """One clip with these audio tracks (None cannot be decoded) and one sound."""

    def decode(path: Path, track: int = 0) -> Samples:
        samples = sound if path.suffix == ".wav" else tracks[track]
        if samples is None:
            raise TakesError(f"track {track} could not be decoded.")
        return samples

    def streams(path: Path) -> tuple[bool, int]:
        return (False, 1) if path.suffix == ".wav" else (True, len(tracks))

    monkeypatch.setattr(presenter_pairing, "_streams", streams)
    monkeypatch.setattr(presenter_pairing, "decode_audio", decode)
    monkeypatch.setattr(presenter_pairing, "probe_video", lambda path: (20.0, [*FPS]))


@pytest.mark.parametrize("broken_first", [False, True])
def test_a_camera_track_that_cannot_be_decoded_is_skipped(
    monkeypatch: pytest.MonkeyPatch, broken_first: bool
) -> None:
    performance = _performance(20)
    tracks = [_heard(performance, 2), None]
    _fake_files(
        monkeypatch, tracks[::-1] if broken_first else tracks, _heard(performance, 3)
    )
    result = pair_files([Path("phone.mov"), Path("sound.wav")])
    assert [clip.state for clip in result.clips] == ["paired"]
    assert result.unreadable == ()


def test_a_clip_is_unreadable_when_none_of_its_sound_can_be_decoded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    files = [Path("phone.mov"), Path("sound.wav")]
    _fake_files(monkeypatch, [None, None], _performance(20))
    result = pair_files(files)
    assert result.clips == ()
    assert [(f.path, f.detail) for f in result.unreadable] == [
        (files[0], "track 0 could not be decoded.")
    ]
    # A clip that simply has no sound is still a clip.
    _fake_files(monkeypatch, [], _performance(20))
    assert [clip.state for clip in pair_files(files).clips] == ["unsure"]


@pytest.mark.parametrize("sound_s", [20, 25, 30])
def test_pairing_coverage_uses_picture_duration(
    monkeypatch: pytest.MonkeyPatch, sound_s: int
) -> None:
    performance = _performance(30)
    camera = _heard(_part(performance, 0, 20), 2)
    sound = _heard(_part(performance, 0, sound_s), 3)
    _fake_files(monkeypatch, [camera], sound)
    monkeypatch.setattr(
        presenter_pairing, "probe_video", lambda path: (25.0, [*FPS])
    )
    (paired,) = pair_files([Path("phone.mov"), Path("sound.wav")]).clips
    assert paired.state == "paired"
    assert paired.chosen is not None
    assert paired.chosen.clip_s == 20.0
    assert paired.chosen.covers == pytest.approx((0.0, 20.0), abs=0.01)
    assert paired.covers == pytest.approx((0.0, min(25, sound_s)), abs=0.01)
    if sound_s == 20:
        assert describe(paired).endswith(
            "It covers only 0.0 to 20.0 seconds of the 25.0-second clip."
        )
    else:
        assert "covers" not in describe(paired)
    delayed = nudge(paired, 30)
    assert delayed.covers == pytest.approx(
        (1.001, min(25.0, sound_s + 1.001)), abs=0.01
    )
    assert delayed.chosen == paired.chosen
    assert use_camera_sound(delayed).covers is None
    assert use_camera_sound(use_camera_sound(delayed), False) == delayed


def test_sound_that_covers_only_part_of_the_clip_says_so() -> None:
    performance = _performance(60)
    camera = _heard(performance, 2)
    late = describe(_pair(camera, late=_part(performance, 20, 40)))
    assert late.endswith("It covers only 20.0 to 60.0 seconds of the 60.0-second clip.")
    early = describe(_pair(camera, early=_part(performance, 0, 25)))
    assert early.endswith("It covers only 0.0 to 25.0 seconds of the 60.0-second clip.")
    whole = _pair(_heard(_part(performance, 5, 40), 2), whole=performance)
    assert "covers" not in describe(whole)
    # Sound nudged right past the end is still described.
    gone = describe(nudge(_pair(camera, late=_part(performance, 20, 40)), 1300))
    assert gone.endswith("It covers none of the clip.")
    # A nudge moves which part is covered.
    moved = describe(nudge(_pair(camera, late=_part(performance, 20, 40)), 30))
    assert moved.endswith(
        "It covers only 21.0 to 60.0 seconds of the 60.0-second clip."
    )


def _clip(path: Path, tracks: list[Samples], duration: int = 20) -> None:
    command = ["ffmpeg", "-v", "error", "-f", "lavfi"]
    command += ["-i", f"testsrc=size=64x36:rate=30000/1001:duration={duration}"]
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


@pytest.mark.slow
def test_equal_sound_evidence_cli_both_orders(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    camera = _performance(25)
    heard = _heard(camera, 6)
    clip = tmp_path / "camera.mov"
    left, right = tmp_path / "left.wav", tmp_path / "right.wav"
    missing = tmp_path / "missing.wav"
    _clip(clip, [camera], duration=25)
    write_wav(left, np.concatenate([_performance(4, 2), heard, _performance(2, 3)]))
    write_wav(right, np.concatenate([_performance(5, 4), heard, _performance(1, 5)]))

    result = pair_files([clip, left, right, missing])
    (found,) = result.clips
    checks = {c.sound: c for c in found.checks}
    assert set(checks) == {str(left), str(right)}
    for path, offset in ((left, 4.0), (right, 5.0)):
        check = checks[str(path)]
        assert check.problem is None
        assert check.offset_s == pytest.approx(offset, abs=1 / RATE)
        assert check.covers == pytest.approx((0.0, 25.0))
    assert presenter_pairing._rank(checks[str(left)]) == presenter_pairing._rank(
        checks[str(right)]
    )

    outputs = []
    for first, second in ((left, right), (right, left)):
        assert main([str(p) for p in (clip, first, second, missing)]) == 0
        outputs.append(capsys.readouterr().out)
    expected = f"{clip}: check sync. Multiple sound files match equally well."
    assert [out.splitlines()[0] for out in outputs] == [expected, expected]
    for output in outputs:
        assert f"{left}: not paired with any clip." in output
        assert f"{right}: not paired with any clip." in output
        assert f"{missing}: can't read." in output
    assert found.state == "unsure" and found.chosen is None
    assert set(result.unused_sounds) == {str(left), str(right)}
    assert [f.path for f in result.unreadable] == [missing]

    assert main([str(clip), str(left)]) == 0
    assert f"{clip}: paired with {left}, which starts 4.000 seconds" in (
        capsys.readouterr().out
    )
