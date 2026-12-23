"""Real-ffmpeg Research cuts whose sound starts just before the picture (#1962)."""

from __future__ import annotations

import hashlib
import json
import math
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from functools import partial
from pathlib import Path
from typing import Any, cast

import opentimelineio as otio  # type: ignore[import-untyped]
import pytest
from issue174_media_fixture import decode_frame_ordinals, generate_synthetic_media
from vera_timeline_agent import prep_media_inputs, v2_package
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.media_preparation import (
    MediaInspection,
    MediaPreparationError,
    MediaTools,
    _prepare_media,
    _verify_descriptor,
    inspect_media,
)
from vera_timeline_agent.media_preparation_support import sound_starts_too_early
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.research_cut_binding import bind_research_cut, cut_identity

Json = dict[str, Any]
CLIP_ID = "d3e55d4a-72a9-4900-92a0-033d184a7cc8"
COMPILER = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"
NTSC = Fraction(24000, 1001)
RATES = (NTSC, Fraction(25), Fraction(30000, 1001))
DURATION_MS = 2000
SOURCE_FRAMES = 140
# #688 recorded "18 combinations, 9 early" but not which; these reproduce that split.
CASES = [
    (NTSC, 0, False),
    (NTSC, 300, True),
    (NTSC, 1001, False),
    (NTSC, 1010, True),
    (NTSC, 1100, True),
    (NTSC, 1234, False),
    (Fraction(25), 0, False),
    (Fraction(25), 7, True),
    (Fraction(25), 100, True),
    (Fraction(25), 1250, True),
    (Fraction(25), 1800, False),
    (Fraction(25), 1239, False),
    (Fraction(30000, 1001), 0, False),
    (Fraction(30000, 1001), 7, True),
    (Fraction(30000, 1001), 40, True),
    (Fraction(30000, 1001), 1250, True),
    (Fraction(30000, 1001), 1001, False),
    (Fraction(30000, 1001), 1234, False),
]


def _run(*command: str | Path) -> bytes:
    return subprocess.run(
        [str(part) for part in command], check=True, capture_output=True
    ).stdout


def research_cut(
    source: Path,
    output: Path,
    start_ms: int,
    *extra: str,
    duration_ms: int = DURATION_MS,
) -> Path:
    """Research's renderer arguments (packages/media/src/video.ts), unchanged."""
    _run(
        *("ffmpeg", "-v", "error", "-nostdin", "-i", source),
        *("-ss", f"{start_ms / 1000:.3f}", "-t", f"{duration_ms / 1000:.3f}"),
        *("-map", "0:v:0", "-map", "0:a:0", "-sn", "-dn"),
        *("-map_metadata", "-1", "-map_chapters", "-1"),
        *("-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p"),
        *("-crf", "20", "-c:a", "aac", "-fps_mode:v", "passthrough"),
        *("-movflags", "+faststart"),
        *extra,
        output,
    )
    return output


def _snapshot(start_ms: int, duration_ms: int) -> Json:
    return {
        "clipId": CLIP_ID,
        "clipVersion": 7,
        "researchProjectId": CLIP_ID,
        "catalogVideoId": CLIP_ID,
        "video": {
            "youtubeVideoId": "abcdefghijk",
            "canonicalUrl": "https://youtu.be/abcdefghijk",
            "title": "Generated cut",
        },
        "loggedSelection": {
            "trackId": CLIP_ID,
            "transcriptVersion": 1,
            "firstSegmentId": CLIP_ID,
            "lastSegmentId": CLIP_ID,
            "exportStartMs": start_ms,
            "exportEndMs": start_ms + duration_ms,
            "transcriptStartMs": start_ms,
            "transcriptEndMs": start_ms + duration_ms,
            "timingPrecision": "cue",
            "text": "Generated caption",
        },
        "englishText": "Generated caption",
    }


@dataclass
class Case:
    cut: Path
    media: MediaInspection
    script: Path
    inputs: Path
    project: Path
    source_frames: tuple[int, ...]

    @property
    def lead(self) -> Fraction:
        """Seconds of sound before the first picture, from decoded timestamps."""
        assert self.media.audio_origin is not None
        return self.media.pts_origin - self.media.audio_origin


def _case(
    root: Path,
    rate: Fraction,
    start_ms: int,
    *extra: str,
    sample_rate: int = 48000,
    selection: tuple[int, int] | None = None,
    duration_ms: int = DURATION_MS,
    audio_policy: str = "full",
) -> Case:
    frames = tuple(range(8, SOURCE_FRAMES, 8))
    source = generate_synthetic_media(
        root / "source",
        rate=rate,
        frame_count=SOURCE_FRAMES,
        flash_frames=frames,
        audio_sample_rate=sample_rate,
        mux_aac=True,
    )
    assert source.muxed_path is not None
    export = root / "export"
    export.mkdir(parents=True)
    cut = research_cut(
        source.muxed_path,
        export / f"{CLIP_ID}.mp4",
        start_ms,
        *extra,
        duration_ms=duration_ms,
    )
    subtitle = export / f"{CLIP_ID}.en.srt"
    subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nGenerated caption\n")
    snapshot = _snapshot(start_ms, duration_ms)
    artifacts = [
        {
            "name": path.name,
            "byteSize": path.stat().st_size,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }
        for path in (cut, subtitle)
    ]
    (export / f"{CLIP_ID}.json").write_text(
        json.dumps({**cut_identity(snapshot), "clipVersion": 7, "artifacts": artifacts})
    )
    fixture = json.loads(
        (
            COMPILER / "visual-only-image-still-25fps-default.input.golden.json"
        ).read_bytes()
    )
    document, dependencies = fixture["document"], fixture["dependencies"]
    row = document["activeDraft"]["blocks"][0]
    row["researchClip"] = snapshot
    row["payload"]["audioPolicy"] = audio_policy
    bind_research_cut(row, export, MediaTools())
    if selection is not None:
        start, end = selection
        row["visualOnlyTiming"]["selectedSourceRange"] = {
            "startFrame": start,
            "durationFrames": end - start,
        }
    dependencies["timeline"]["frameRate"] = {"numerator": 24000, "denominator": 1001}
    dependencies["occurrenceResolutions"] = []
    dependencies["preparedMedia"] = []
    dependencies["tracks"].append(
        {"id": "source-audio", "kind": "audio", "index": 5, "name": "Source audio"}
    )
    dependencies["roles"]["sourceAudioTrackIds"] = ["source-audio"]
    script, inputs, project = root / "script.json", root / "inputs", root / "project"
    script.write_text(json.dumps(document))
    inputs.mkdir()
    (inputs / "compiler-dependencies.json").write_text(json.dumps(dependencies))
    (inputs / "media-paths.json").write_text("{}")
    (project / "Media").mkdir(parents=True)
    media = inspect_media(
        cut, video_stream_index=0, audio_stream_index=1, tools=MediaTools()
    )
    return Case(cut, media, script, inputs, project, frames)


def _prepare(case: Case, monkeypatch: pytest.MonkeyPatch) -> Path:
    # Generated media may use an ffmpeg that was never qualified on the Mac.
    monkeypatch.setattr(
        prep_media_inputs,
        "prepare_media",
        partial(_prepare_media, qualification_run=True),
    )
    return prepare_project(
        case.script,
        case.inputs,
        case.project,
        acquire=lambda _: case.cut.parent,
        narration=lambda *_: None,
    )


def _compile(prepared: Path) -> Json:
    return invoke_bridge(
        "compile", prepared / "script.json", prepared / "compiler-dependencies.json"
    ).result


def _package(prepared: Path, root: Path) -> Path:
    root.mkdir(exist_ok=True)
    result = _compile(prepared)
    manifest, report = root / "manifest.json", root / "report.json"
    manifest.write_text(result["manifestJson"])
    report.write_text(result["reportJson"])
    paths = [
        {
            key: Path(value)
            for key, value in json.loads((prepared / name).read_bytes()).items()
        }
        for name in ("media-paths.json", "preparation-paths.json")
    ]
    built = v2_package.build_v2_package(
        manifest,
        report,
        prepared / "script.json",
        prepared / "compiler-dependencies.json",
        root / "delivery",
        media_paths=paths[0],
        preparation_paths=paths[1],
    )
    return built.project_root / "Builds" / built.build_id


def _pcm(path: Path) -> list[int]:
    raw = _run(
        *("ffmpeg", "-v", "error", "-nostdin", "-i", path, "-map", "0:a:0"),
        *("-ar", "48000", "-ac", "1", "-f", "s16le", "-"),
    )
    return [
        int.from_bytes(raw[i : i + 2], "little", signed=True)
        for i in range(0, len(raw), 2)
    ]


def _click(samples: list[int], near: Fraction, within: Fraction) -> int:
    """Loudest sample in the window; generated clicks are eight frames apart."""
    center, reach = round(near * 48000), round(within * 48000)
    low = max(0, center - reach)
    window = samples[low : center + reach]
    peak = max(range(len(window)), key=lambda index: abs(window[index]))
    assert abs(window[peak]) > 1000, "no click near the expected time"
    return low + peak


def _assert_sync(case: Case, build: Path) -> None:
    """Find the same picture and click in the cut and in the delivered timeline."""
    timeline = otio.adapters.read_from_file(str(build / "timeline.otio"))
    package = build.parents[1]

    def only_clip(tracks: Any) -> tuple[Path, Any]:
        clips = [
            (track, clip)
            for track in tracks
            for clip in track.find_clips()
            if not clip.media_reference.is_missing_reference
        ]
        assert len(clips) == 1
        track, clip = clips[0]
        assert track.range_of_child(clip).start_time.value == 0
        return package / clip.media_reference.target_url, clip.source_range

    document = json.loads(case.script.read_bytes())
    timing = document["activeDraft"]["blocks"][0]["visualOnlyTiming"]
    assert_clip_sync(
        case.cut,
        case.media,
        case.source_frames,
        only_clip(timeline.video_tracks()),
        only_clip(timeline.audio_tracks()),
        selected=timing["selectedSourceRange"]["startFrame"],
    )


def assert_clip_sync(
    cut: Path,
    media: MediaInspection,
    source_frames: tuple[int, ...],
    delivered_picture: tuple[Path, Any],
    delivered_sound: tuple[Path, Any],
    *,
    selected: int = 0,
) -> int:
    """Compare one delivered picture and sound with the cut they came from.

    Returns how many flash-and-click pairs were compared.
    """
    picture, picture_range = delivered_picture
    sound, sound_range = delivered_sound
    assert sound_range.duration.value == picture_range.duration.value
    first = int(picture_range.start_time.value)
    shown = decode_frame_ordinals(picture)[
        first : first + int(picture_range.duration.value)
    ]
    cut_frames = decode_frame_ordinals(cut)
    rate = media.rate
    # Each timeline frame shows the cut picture that is on screen at that instant.
    assert shown == tuple(
        cut_frames[selected + math.floor(index / NTSC * rate)]
        for index in range(len(shown))
    )
    cut_pcm, delivered_pcm = _pcm(cut), _pcm(sound)
    sound_in = Fraction(int(sound_range.start_time.value)) / NTSC * 48000
    assert media.audio_origin is not None
    lead_in = media.pts_origin - media.audio_origin + selected / rate
    checked = 0
    for index, ordinal in enumerate(cut_frames[selected:]):
        on_screen = index / rate
        if ordinal not in source_frames or not (
            1 / rate <= on_screen < len(shown) / NTSC - 1 / rate
        ):
            continue
        if lead_in + on_screen + 1 / rate > Fraction(len(cut_pcm), 48000):
            continue  # The cut's own sound ended before this picture's click.
        # Research's cutter rounds pictures to whole frames, so inside the cut a
        # click can sit up to half a frame off its flash. Delivery must keep that.
        in_cut = _click(cut_pcm, lead_in + on_screen, 3 / rate / 4)
        after_picture = Fraction(in_cut, 48000) - lead_in
        delivered = _click(
            delivered_pcm, after_picture + sound_in / 48000, Fraction(1, 200)
        )
        assert abs(delivered - sound_in - after_picture * 48000) <= 1
        checked += 1
    assert checked >= 3
    return checked


@pytest.mark.slow
@pytest.mark.parametrize(("rate", "start_ms", "early"), CASES)
def test_every_start_and_rate_builds_in_sync(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    rate: Fraction,
    start_ms: int,
    early: bool,
) -> None:
    case = _case(tmp_path / "whole", rate, start_ms)
    assert (case.lead > 0) is early
    assert 0 <= case.lead <= 1 / rate
    prepared = _prepare(case, monkeypatch)
    manifest = _compile(prepared)["manifest"]
    [sound] = [e for e in manifest["events"] if e["kind"] == "source_audio"]
    assert sound["recordRange"]["startFrame"] == 0
    first = sound["audio"]["sampleRange"]["startFrame"]
    assert first == math.ceil(case.lead * 48000)
    _assert_sync(case, _package(prepared, tmp_path))


@pytest.mark.slow
def test_trimmed_early_cut_stays_in_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, NTSC, 1010, selection=(5, 40))
    assert case.lead > 0
    prepared = _prepare(case, monkeypatch)
    _assert_sync(case, _package(prepared, tmp_path))
    # The package check applies the limit itself, not only the compiler.
    monkeypatch.setattr(
        v2_package,
        "sound_starts_too_early",
        lambda video, audio, rate: sound_starts_too_early(video, audio, rate * 2),
    )
    with pytest.raises(v2_package.V2PackageError, match="more than one source frame"):
        _package(prepared, tmp_path / "refused")


def test_limit_is_one_source_frame_of_newly_accepted_sound() -> None:
    zero, frame = Fraction(0), Fraction(1, 25)
    assert not sound_starts_too_early(zero, -frame, Fraction(25))
    assert sound_starts_too_early(zero, -frame - Fraction(1, 48000), Fraction(25))
    # A source with a later logged origin was already accepted, however early.
    assert not sound_starts_too_early(Fraction(7), Fraction(6), Fraction(25))


@pytest.mark.slow
def test_missing_opening_pictures_are_refused_by_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, Fraction(25), 7, "-vf", "select='gte(t,0.1)'")
    assert case.lead > 1 / case.media.rate
    with pytest.raises(Exception, match="more than one source frame before the first"):
        _prepare(case, monkeypatch)
    assert not list((case.project / "Media" / "Build Inputs").glob("*-*"))
    row = json.loads(case.script.read_bytes())["activeDraft"]["blocks"][0]
    _, media, descriptor = bind_research_cut(row, case.cut.parent, MediaTools())
    with pytest.raises(MediaPreparationError, match="audio_starts_too_early"):
        _verify_descriptor(media, cast(Any, descriptor))


@pytest.mark.slow
def test_cut_without_a_picture_is_refused(tmp_path: Path) -> None:
    sound = tmp_path / "sound.mp4"
    _run(
        *("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1"),
        *("-c:a", "aac", sound),
    )
    with pytest.raises(MediaPreparationError, match="ambiguous_streams"):
        inspect_media(
            sound, video_stream_index=0, audio_stream_index=1, tools=MediaTools()
        )
