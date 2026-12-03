from __future__ import annotations

import re
import shutil
import subprocess
from fractions import Fraction
from itertools import pairwise
from pathlib import Path
from unittest.mock import patch

import pytest
from issue600_cropdetect_fixture import (
    OVERRIDE_CONTROL,
    generate_issue600_cropdetect_fixtures,
)
from vera_timeline_agent import cropdetect
from vera_timeline_agent.cropdetect import CropRect, analyze_media


@pytest.mark.slow
def test_ffmpeg_whole_range_evidence_rejects_ambiguous_or_unsafe_frames(
    tmp_path: Path,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.skip("ffmpeg and ffprobe are required for synthetic cropdetect fixtures")

    paths = generate_issue600_cropdetect_fixtures(tmp_path, ffmpeg)
    before = paths["letterbox"].read_bytes()
    detections = {
        name: analyze_media(
            path,
            (1.0, 5.0) if name == "outside_range" else (0.0, 4.0),
            timeline_size=(320, 180),
            ffmpeg=ffmpeg,
            ffprobe=ffprobe,
        )
        for name, path in paths.items()
    }

    assert detections["letterbox"].active_rect == CropRect(0, 22, 320, 134)
    assert detections["letterbox"].zoom == 1.3637
    assert detections["pillarbox"].active_rect == CropRect(40, 0, 240, 180)
    assert detections["pillarbox"].zoom == 1.3334
    assert detections["odd_bars"].active_rect == CropRect(0, 20, 320, 138)
    assert detections["pc_letterbox"].active_rect == CropRect(0, 22, 320, 134)
    assert detections["pc_letterbox"].color_range == "pc"
    assert detections["outside_range"].active_rect == CropRect(0, 22, 320, 134)

    expected_refusals = {
        "asymmetric": "invalid_geometry",
        "near_black": "insufficient_evidence",
        "changing": "changing",
        "dark_title": "invalid_geometry",
        "noisy_bars": "not_flat_black",
        "subtitle": "changing",
        "fade": "insufficient_evidence",
        "portrait": "zoom_exceeds_limit",
        "offset_pts": "range_clock_mismatch",
    }
    for name, reason in expected_refusals.items():
        assert detections[name].active_rect is None, name
        assert detections[name].refusal_reason == reason, name

    for name, detection in detections.items():
        if detection.refusal_reason in {
            "insufficient_evidence",
            "range_clock_mismatch",
        }:
            continue
        assert len(detection.samples) >= 12, name
        assert detection.sample_stride == 2, name
        assert all(
            left.pts_seconds < right.pts_seconds
            for left, right in pairwise(detection.samples)
        )
    assert detections["outside_range"].used_range == (1.0, 5.0)
    short = analyze_media(
        paths["letterbox"],
        (0.0, 1.0),
        timeline_size=(320, 180),
        ffmpeg=ffmpeg,
        ffprobe=ffprobe,
    )
    assert short.refusal_reason == "insufficient_evidence"
    assert short.frame_rate == detections["letterbox"].frame_rate
    assert paths["letterbox"].read_bytes() == before
    assert OVERRIDE_CONTROL["source_fixture"] == "letterbox"
    assert OVERRIDE_CONTROL["expected_action"] == "preserve-explicit-framing"


@pytest.mark.slow
@pytest.mark.parametrize("rate", ["24", "24000/1001"])
@pytest.mark.parametrize(("codec", "suffix"), [("libx264", ".mp4"), ("ffv1", ".mkv")])
def test_ffmpeg_analyzes_only_the_used_frames(
    tmp_path: Path, subtests: pytest.Subtests, rate: str, codec: str, suffix: str
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.skip("ffmpeg and ffprobe are required for synthetic cropdetect fixtures")

    path = tmp_path / f"letterbox{suffix}"
    subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"testsrc2=s=320x134:r={rate}:d=5,pad=320:180:0:23:black",
            "-c:v",
            codec,
            "-pix_fmt",
            "yuv420p",
            "-color_range",
            "tv",
            "-colorspace",
            "bt709",
            str(path),
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )
    before = path.read_bytes()
    frame_period = 1 / Fraction(rate)
    for first, stop in [(0, 120), (0, 96), (12, 108), (13, 109)]:
        with subtests.test(first=first, stop=stop):
            start, end = float(first * frame_period), float(stop * frame_period)
            with patch.object(
                cropdetect, "_read_luma_samples", wraps=cropdetect._read_luma_samples
            ) as read_luma:
                detection = analyze_media(
                    path,
                    (start, end),
                    timeline_size=(320, 180),
                    ffmpeg=ffmpeg,
                    ffprobe=ffprobe,
                )
            assert detection.accepted, detection.refusal_reason
            assert detection.zoom == 1.3637
            expected_frames = range(first, stop, 4)
            assert len(detection.samples) == len(expected_frames)
            read_luma.assert_called_once()
            *_, crop_records, _ = read_luma.call_args.args
            assert [
                (sample.pts_seconds, sample.cropdetect_rect)
                for sample in detection.samples
            ] == crop_records
            for index, (sample, frame) in enumerate(
                zip(detection.samples, expected_frames, strict=True)
            ):
                assert sample.frame_index == index
                assert sample.active_rect == CropRect(0, 22, 320, 134)
                assert sample.pts_seconds == pytest.approx(
                    float(frame * frame_period), abs=0.00051
                )
                assert sample.pts_seconds < end
    assert path.read_bytes() == before


@pytest.mark.slow
def test_ffmpeg_bounds_decoding_to_near_the_used_range(
    tmp_path: Path, subtests: pytest.Subtests
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.skip("ffmpeg and ffprobe are required for synthetic cropdetect fixtures")

    path = tmp_path / "long-letterbox.mp4"
    subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=64x48:r=24:d=60,pad=64:64:0:8:black",
            "-c:v",
            "libx264",
            "-g",
            "24",
            "-bf",
            "3",
            "-color_range",
            "tv",
            "-colorspace",
            "bt709",
            str(path),
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )

    with (
        patch.object(cropdetect, "_run_process", wraps=cropdetect._run_process) as run,
        patch.object(
            cropdetect, "_run_raw_frames", wraps=cropdetect._run_raw_frames
        ) as run_luma,
    ):
        detection = analyze_media(
            path, (2.5, 6.5), timeline_size=(64, 64), ffmpeg=ffmpeg, ffprobe=ffprobe
        )

    assert detection.accepted, detection.refusal_reason
    assert len(detection.samples) == 24
    crop_command, _ = run.call_args.args
    luma_command, *_ = run_luma.call_args.args
    for analysis_pass, command in [("crop", crop_command), ("luma", luma_command)]:
        with subtests.test(analysis_pass=analysis_pass):
            verbose_command = command.copy()
            verbose_command[verbose_command.index("-loglevel") + 1] = "verbose"
            result = subprocess.run(
                verbose_command,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                timeout=30,
            )
            decoded = re.search(r"\b(\d+) frames decoded\b", result.stderr)
            assert decoded is not None, result.stderr
            # Allow for seek preroll and the lookahead needed for reordered frames.
            assert 96 <= int(decoded[1]) <= 144


def test_ffmpeg_bounds_by_source_frame_when_timestamps_round_down(
    tmp_path: Path,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.skip("ffmpeg and ffprobe are required for synthetic cropdetect fixtures")

    path = tmp_path / "rounded-down.mkv"
    subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x134:r=24:d=5,pad=320:180:0:23:black",
            "-vf",
            "settb=1/1000,setpts='floor(N*1000/24)'",
            "-fps_mode",
            "passthrough",
            "-enc_time_base",
            "1/1000",
            "-c:v",
            "ffv1",
            "-pix_fmt",
            "yuv420p",
            "-color_range",
            "tv",
            "-colorspace",
            "bt709",
            str(path),
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )
    # Frame 100 is stored at 4.166 s, before the exact 100/24 end boundary.
    for first, stop in [(0, 100), (13, 113)]:
        detection = analyze_media(
            path,
            (first / 24, stop / 24),
            timeline_size=(320, 180),
            ffmpeg=ffmpeg,
            ffprobe=ffprobe,
        )
        assert detection.accepted, detection.refusal_reason
        assert detection.zoom == 1.3637
        assert len(detection.samples) == len(range(first, stop, 4)) == 25
