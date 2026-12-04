from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest
from issue174_media_fixture import generate_synthetic_media
from vera_timeline_agent.media_preparation import (
    MediaPreparationError,
    MediaTools,
    inspect_media,
    preparation_geometry,
    verify_video_cadence,
)


@pytest.mark.slow
def test_real_source_inspection(tmp_path: Path) -> None:
    fixture = generate_synthetic_media(tmp_path, frame_count=60)
    inspected = inspect_media(
        fixture.path, video_stream_index=0, audio_stream_index=None, tools=MediaTools()
    )
    assert inspected.rate == 25
    assert inspected.pts_origin == 0
    assert len(inspected.video_frames) == 60


def test_exact_geometry_and_nonzero_origins() -> None:
    geometry = preparation_geometry(
        source_rate=Fraction(25),
        target_rate=Fraction(24000, 1001),
        origin_frame=3000,
        lower_frame=3000,
        upper_frame=3300,
        in_frame=3010,
        duration=Fraction(1001, 100),
    )
    assert geometry.start == Fraction(2, 5)
    assert geometry.end == Fraction(1041, 100)
    assert geometry.required_end_frame == 3261
    assert geometry.frame_count == 240
    assert geometry.selected_package_frame(239) == 259
    assert geometry.cover_surplus == Fraction(3, 100)


@pytest.mark.parametrize("rate,count", [(25, 250), (30, 300)])
def test_complete_clip_endpoint(rate: int, count: int) -> None:
    geometry = preparation_geometry(
        source_rate=Fraction(rate),
        target_rate=Fraction(24000, 1001),
        origin_frame=0,
        lower_frame=0,
        upper_frame=count,
        in_frame=0,
        duration=Fraction(count, rate),
    )
    assert geometry.frame_count == 240
    assert geometry.terminal_quantization == Fraction(1, 100)
    assert geometry.cover_surplus == 0
    assert Fraction(geometry.selected_package_frame(239), rate) < geometry.end


def test_short_source_and_missing_handles_refuse() -> None:
    with pytest.raises(MediaPreparationError, match="source_shortage"):
        preparation_geometry(
            source_rate=Fraction(25),
            target_rate=Fraction(24000, 1001),
            origin_frame=0,
            lower_frame=0,
            upper_frame=250,
            in_frame=0,
            duration=Fraction(1001, 100),
        )
    with pytest.raises(MediaPreparationError, match="source_shortage"):
        preparation_geometry(
            source_rate=Fraction(25),
            target_rate=Fraction(24000, 1001),
            origin_frame=0,
            lower_frame=0,
            upper_frame=100,
            in_frame=0,
            duration=Fraction(1),
            pre_handle=Fraction(1001, 24000),
        )


def test_tick_bounded_cfr_but_false_labels_vfr_and_duplicates_refuse() -> None:
    # Matroska can quantize a true 23.976 cadence to millisecond ticks.
    times = [round(n * Fraction(1001, 24)) for n in range(60)]
    frames = [{"pts": pts, "duration": 42, "interlaced_frame": 0} for pts in times]
    verify_video_cadence(frames, Fraction(24000, 1001), Fraction(1, 1000))
    for replacement in (times[12] + 10, times[11]):
        changed = [dict(frame) for frame in frames]
        changed[12]["pts"] = replacement
        with pytest.raises(MediaPreparationError, match="unsupported_vfr_or_timebase"):
            verify_video_cadence(changed, Fraction(24000, 1001), Fraction(1, 1000))


def test_unqualified_conversion_and_fractional_target_handle_refuse() -> None:
    with pytest.raises(MediaPreparationError, match="unsupported_conversion"):
        preparation_geometry(
            source_rate=Fraction(50),
            target_rate=Fraction(24000, 1001),
            origin_frame=0,
            lower_frame=0,
            upper_frame=100,
            in_frame=0,
            duration=Fraction(1),
        )
    with pytest.raises(MediaPreparationError, match="unsupported_handles"):
        preparation_geometry(
            source_rate=Fraction(25),
            target_rate=Fraction(24000, 1001),
            origin_frame=0,
            lower_frame=0,
            upper_frame=100,
            in_frame=5,
            duration=Fraction(1),
            pre_handle=Fraction(1, 100),
        )


def test_logged_timestamp_end_excludes_aac_padding() -> None:
    from vera_timeline_agent.media_preparation import logged_audio_timestamp_end

    audio = {"start_pts": 0, "duration_ts": 149760, "time_base": "1/48000"}
    frames = [
        {"pts": 0, "duration": 1024, "nb_samples": 1024},
        {"pts": 149504, "duration": 256, "nb_samples": 1024},
    ]
    end = logged_audio_timestamp_end(audio, frames)
    assert end == Fraction(78, 25)
    assert Fraction(150000, 48000) > end


def test_logged_timestamp_end_nonzero_origin_older_duration_and_caps() -> None:
    from vera_timeline_agent.media_preparation import logged_audio_timestamp_end

    # MOV stream duration is measured from zero (it includes the start offset).
    audio = {"start_pts": 441, "duration_ts": 44541, "time_base": "1/44100"}
    frames = [
        {"pts": 441, "pkt_duration": 1024},
        {"pts": 44000, "pkt_duration": 541},
    ]
    assert logged_audio_timestamp_end(audio, frames) == Fraction(44541, 44100)
    # A longer stream label is capped by the terminal frame timestamp.
    audio["duration_ts"] = 44551
    assert logged_audio_timestamp_end(audio, frames) == Fraction(44541, 44100)
    # A shorter stream label wins over a longer terminal frame.
    audio["duration_ts"] = 44200
    assert logged_audio_timestamp_end(audio, frames) == Fraction(44200, 44100)
    # Equality at the end is representable exactly.
    assert logged_audio_timestamp_end(
        {"start_pts": "0", "duration_ts": "48000", "time_base": "1/48000"},
        [{"pts": 47000, "duration": "N/A", "pkt_duration": "N/A"}],
    ) == Fraction(1)


def test_logged_timestamp_end_does_not_double_count_leading_empty_edit() -> None:
    from vera_timeline_agent.media_preparation import logged_audio_timestamp_end

    # Real ffprobe output for AAC behind a 10 ms leading empty edit: the stream
    # starts at 480 and its duration already runs to the presentation end 150720.
    audio = {"start_pts": 480, "duration_ts": 150720, "time_base": "1/48000"}
    frames = [{"pts": 480, "duration": "N/A"}, {"pts": 150464, "duration": "N/A"}]
    assert logged_audio_timestamp_end(audio, frames) == Fraction(150720, 48000)
    frames[-1]["duration"] = 256
    assert logged_audio_timestamp_end(audio, frames) == Fraction(150720, 48000)


@pytest.mark.parametrize(
    "audio",
    [
        {"start_pts": 0, "duration_ts": 0, "time_base": "1/48000"},
        {"start_pts": 0, "duration_ts": "N/A", "time_base": "1/48000"},
        {"start_pts": 0, "duration_ts": 1.5, "time_base": "1/48000"},
        {"start_pts": 0, "duration_ts": True, "time_base": "1/48000"},
        {"start_pts": 0, "duration_ts": 100, "time_base": "0/1"},
        {"start_pts": 0, "duration_ts": 100, "time_base": "1/10"},
        {"start_pts": 0, "duration_ts": 100},
        {"start_pts": 0, "duration_ts": 10, "time_base": "1/48000"},
    ],
)
def test_logged_timestamp_end_refuses_unverifiable_stream(
    audio: dict[str, Any],
) -> None:
    from vera_timeline_agent.media_preparation import (
        MediaPreparationError,
        logged_audio_timestamp_end,
    )

    frames = [{"pts": 0, "duration": 1024}, {"pts": 50, "duration": 10}]
    with pytest.raises(MediaPreparationError):
        logged_audio_timestamp_end(audio, frames)
    with pytest.raises(MediaPreparationError):
        logged_audio_timestamp_end(
            {"start_pts": 0, "duration_ts": 99, "time_base": "1/48000"}, []
        )


def test_logged_timestamp_end_fragmented_delayed_start_is_not_cut_short() -> None:
    from vera_timeline_agent.media_preparation import (
        MediaPreparationError,
        logged_audio_timestamp_end,
    )

    # Real ffprobe output for fragmented AAC with a delayed start: duration_ts
    # is measured from start_pts, so the end is start + duration (151168).
    audio = {"start_pts": 3744, "duration_ts": 147424, "time_base": "1/48000"}
    frames: list[dict[str, Any]] = [
        {"pts": 3744, "duration": 1024},
        {"pts": 150176, "duration": 992},
    ]
    assert logged_audio_timestamp_end(audio, frames) == Fraction(151168, 48000)
    # Without terminal duration the bound stays conservative: refuse, not guess.
    frames[-1]["duration"] = "N/A"
    with pytest.raises(MediaPreparationError):
        logged_audio_timestamp_end(audio, frames)


def test_logged_timestamp_end_fragmented_review_numbers() -> None:
    from vera_timeline_agent.media_preparation import logged_audio_timestamp_end

    audio = {"start_pts": 3744, "duration_ts": 154624, "time_base": "1/48000"}
    frames = [{"pts": 3744, "duration": 1024}, {"pts": 157344, "duration": 1024}]
    assert logged_audio_timestamp_end(audio, frames) == Fraction(158368, 48000)


def _mp4_box(kind: bytes, payload: bytes) -> bytes:
    return (8 + len(payload)).to_bytes(4, "big") + kind + payload


def _synthetic_audio_mp4(
    path: Path, edits: list[tuple[int, int]], *, rate: bytes = b"\x00\x01\x00\x00"
) -> Path:
    elst = (
        bytes(4)
        + len(edits).to_bytes(4, "big")
        + b"".join(
            duration.to_bytes(4, "big")
            + media_time.to_bytes(4, "big", signed=True)
            + rate
            for duration, media_time in edits
        )
    )
    mvhd = bytes(12) + (1000).to_bytes(4, "big") + bytes(8)
    hdlr = bytes(8) + b"soun" + bytes(12)
    trak = _mp4_box(
        b"trak",
        _mp4_box(b"mdia", _mp4_box(b"hdlr", hdlr))
        + _mp4_box(b"edts", _mp4_box(b"elst", elst)),
    )
    path.write_bytes(
        _mp4_box(b"ftyp", b"isom" + bytes(8))
        + _mp4_box(b"moov", _mp4_box(b"mvhd", mvhd) + trak)
    )
    return path


@pytest.mark.parametrize(
    ("edits", "expected"),
    [
        ([(3008, 0)], Fraction(3008, 1000)),
        ([(10, -1), (3000, 0)], Fraction(3010, 1000)),
        ([(3000, 0), (7, -1)], Fraction(3000, 1000)),
        # Contiguous media edits: the end of the last one, trailing silence excluded.
        ([(3000, 0), (8, 3000), (7, -1)], Fraction(3008, 1000)),
        ([(10, -1), (1000, 0), (2000, 1000), (7, -1)], Fraction(3010, 1000)),
        # Several trailing (or leading) empty edits are one stretch of silence.
        ([(3000, 0), (7, -1), (3, -1)], Fraction(3000, 1000)),
        ([(4, -1), (6, -1), (3000, 0)], Fraction(3010, 1000)),
        # Any shape: the cap is the end of the last media edit (it can only
        # tighten). Interior empty edits count as presentation time before it.
        ([(3000, 0), (7, -1), (5, 3000)], Fraction(3012, 1000)),
        ([(7, -1), (7, -1), (3000, 0)], Fraction(3014, 1000)),
        ([(1000, 0), (7, -1), (2000, 1000)], Fraction(3007, 1000)),
        ([(7, -1)], None),
        # Zero-length empty edits are zero; they never discard the cap.
        ([(0, -1), (3000, 0)], Fraction(3000, 1000)),
        ([(3000, 0), (0, -1), (5, -1)], Fraction(3000, 1000)),
        ([(3008, 0), (0, -1), (0, -1)], Fraction(3008, 1000)),
        # A zero-duration media edit ("rest of the media" in a fragmented
        # file) states no end, so no cap is added.
        ([(3000, 0), (0, 3000)], None),
    ],
)
def test_audio_track_playable_end_shapes(
    tmp_path: Path, edits: list[tuple[int, int]], expected: Fraction | None
) -> None:
    from vera_timeline_agent.media_preparation import audio_track_playable_end

    video = _synthetic_audio_mp4(tmp_path / "a.mp4", edits)
    assert audio_track_playable_end(video, 0) == expected


def test_audio_track_playable_end_ignores_non_unit_rate(tmp_path: Path) -> None:
    from vera_timeline_agent.media_preparation import audio_track_playable_end

    video = _synthetic_audio_mp4(
        tmp_path / "a.mp4", [(3000, 0)], rate=b"\x00\x02\x00\x00"
    )
    assert audio_track_playable_end(video, 0) is None
    assert audio_track_playable_end(video, 5) is None
