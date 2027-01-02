"""Read verified project-local Research media for the local authoring host."""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import wave
from array import array
from collections.abc import Iterator
from contextlib import contextmanager
from fractions import Fraction
from pathlib import Path
from typing import Any, cast

from .build_jobs import BuildJobError
from .build_stage_receipt import hash_file
from .media_preparation import MediaPreparationError, MediaTools
from .music_input import (
    DEFAULT_ROW_AUDIO_TREATMENT,
    _plain_music_path,
    freeze_row_audio_treatment,
    music_event_id,
    resolve_music_bindings,
)
from .prep_media_research import (
    DEFAULT_CATALOG_ORIGIN,
    DEFAULT_RESEARCH_ORIGIN,
    ResearchCutAuthorizationError,
    ResearchCutBusyError,
)
from .research_cut_binding import (
    CutGeometry,
    Json,
    bind_research_cut,
    copy_cut,
    cut_geometry,
    cut_manifest_hash,
    find_cached_research_cut,
    geometry_receipt,
    read_cached_cut_clock,
    read_cut_manifest,
    research_clip_folder,
    reuse_geometry,
    revision_matches,
    verified_presentation_clock,
)
from .research_music import locate_research_music, prepare_clip_audio, prepare_selection


def read_cut_clock(
    root: Path, request: dict[str, Any], cancel: threading.Event | None = None
) -> None:
    """Read only the verified project-local old cut, with cooperative cancellation."""
    tools = MediaTools(cancel=cancel)
    if set(request) != {"action", "researchProjectId", "clipId", "clipVersion"}:
        raise ValueError("Unexpected Research cut clock request fields")
    result = read_cached_cut_clock(root, request, tools)
    tools.check_cancel()
    print(json.dumps(result))


# Internal worker scheduling limit, not a new product trim limit.
LIBRARY_SEGMENT_SECONDS = 3
# Match the host's buffered worker ceiling; never publish a partial MP4.
LIBRARY_SEGMENT_MAX_BYTES = 64 * 1024 * 1024
# One waveform step: 100 samples of the 48 kHz source, 1/480 s.
PEAK_SAMPLES = 100


def preview_audio_bounds(
    start: int, end: int, rate: Fraction, sample_rate: int
) -> tuple[int, int]:
    """Absolute half-open sample boundaries on the verified cut's video clock."""
    if not 0 <= start < end or rate <= 0 or sample_rate <= 0:
        raise ValueError("Invalid verified preview interval")
    return math.ceil(start * sample_rate / rate), math.ceil(end * sample_rate / rate)


# A second of preroll primes the audio decoder before the first kept sample.
SEEK_PREROLL_SECONDS = 1


class StaleReceiptError(Exception):
    """The verified package no longer matches the caller's earlier full proof."""


def _seek(geometry: CutGeometry, start: int) -> list[str]:
    """Input options that keep original timestamps; empty to decode from zero.

    The seek only skips decoding. The filters select by the verified clock, so
    where the demuxer lands cannot move a boundary.
    """
    if geometry.audio_origin is None:
        return []
    offset = geometry.audio_origin - geometry.pts_origin
    position = start / geometry.rate - SEEK_PREROLL_SECONDS
    if not geometry.seekable or position <= max(Fraction(0), offset):
        return []
    return [
        "-copyts",
        "-seek_timestamp",
        "1",
        "-noaccurate_seek",
        "-ss",
        f"{float(geometry.pts_origin + position):.6f}",
    ]


def _picture_filter(geometry: CutGeometry, start: int, end: int, seek: bool) -> str:
    if not seek:
        return f"trim=start_frame={start}:end_frame={end},setpts=PTS-STARTPTS"
    # Half a frame either side of verified CFR timestamps is unambiguous.
    first, last = (
        float(geometry.pts_origin + (frame - Fraction(1, 2)) / geometry.rate)
        for frame in (start, end)
    )
    return f"trim=start={first:.6f}:end={last:.6f},setpts=PTS-STARTPTS"


def _sound_filter(geometry: CutGeometry, start: int, end: int, seek: bool) -> str:
    assert geometry.audio_origin is not None and geometry.sample_rate is not None
    offset = geometry.audio_origin - geometry.pts_origin
    first, last = preview_audio_bounds(start, end, geometry.rate, geometry.sample_rate)
    if seek:
        zero = int(geometry.audio_origin * geometry.sample_rate) - int(
            offset * geometry.sample_rate
        )
        return (
            f"atrim=start_pts={zero + first}:end_pts={zero + last},asetpts=PTS-STARTPTS"
        )
    # Align to video frame zero, including silence for a late audio start.
    return (
        f"asetpts=PTS-STARTPTS+({offset.numerator}/{offset.denominator})/TB,"
        "aresample=async=1:first_pts=0,"
        f"atrim=start_sample={first}:end_sample={last},"
        "asetpts=PTS-STARTPTS"
    )


def frame_command(
    path: Path, geometry: CutGeometry, frame: int, *, library: bool
) -> list[str]:
    seek = _seek(geometry, frame) if library else []
    return [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        *seek,
        "-i",
        str(path),
        "-vf",
        _picture_filter(geometry, frame, frame + 1, True)
        if seek
        else f"select=eq(n\\,{frame})",
        "-frames:v",
        "1",
        "-an",
        "-c:v",
        "png",
        "-threads",
        "1",
        "-f",
        "image2pipe",
        "pipe:1",
    ]


def preview_command(
    path: Path,
    output: Path,
    geometry: CutGeometry,
    start: int,
    end: int,
    *,
    bounded: bool = False,
) -> list[str]:
    if not 0 <= start < end <= geometry.frame_count:
        raise ValueError("Preview is outside verified frames")
    if bounded and end - start > math.ceil(geometry.rate * LIBRARY_SEGMENT_SECONDS):
        raise ValueError("Library segment exceeds verified frame limit")
    seek = _seek(geometry, start) if bounded else []
    audio = (
        _sound_filter(geometry, start, end, bool(seek))
        if geometry.audio_origin is not None
        else None
    )
    # The Library's fixed MSE codec requires an AAC track in every bounded
    # segment. For a verified video-only source, synthesize transport silence,
    # never a source audio mapping or an audible Script Preview cue.
    transport_silence = bounded and audio is None
    if transport_silence:
        first, last = preview_audio_bounds(start, end, geometry.rate, 48000)
        audio = f"atrim=end_sample={last - first},asetpts=PTS-STARTPTS"
    elif bounded and audio is not None:
        assert geometry.sample_rate is not None
        # A soundtrack may end before the picture; one media timeline still
        # needs a complete audio track in every segment.
        first, last = preview_audio_bounds(
            start, end, geometry.rate, geometry.sample_rate
        )
        audio += f",apad=whole_len={last - first}"
    return [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        *seek,
        "-i",
        str(path),
        *(
            ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono"]
            if transport_silence
            else []
        ),
        "-vf",
        _picture_filter(geometry, start, end, bool(seek)),
        "-map",
        "0:v:0",
        *(
            ["-af", audio, "-map", "1:a:0" if transport_silence else "0:a:0"]
            if audio is not None
            else ["-an"]
        ),
        "-c:v",
        "libx264",
        "-threads",
        "1",
        *(["-preset", "veryfast"] if bounded else []),
        "-bf",
        "0",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-fps_mode",
        "passthrough",
        "-movflags",
        # Bounded segments are appended to one browser media timeline.
        "+empty_moov+default_base_moof+frag_keyframe+delay_moov"
        if bounded
        else "+faststart",
        str(output),
    ]


def _segment_frames(path: Path, tools: MediaTools) -> int:
    counted = tools.run(
        [
            tools.ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-count_packets",
            "-show_entries",
            "stream=nb_read_packets",
            "-of",
            "csv=p=0",
            str(path),
        ],
        timeout=30,
    )
    return int(counted)


def select_cut_source(
    root: Path,
    export_root: Path | None,
    pin: Json,
    *,
    allow_export: bool = True,
    materialize: bool = False,
    require_revision: bool = False,
) -> tuple[Path, bool]:
    """Locate a candidate cut; callers must still verify the entire package."""
    directory = research_clip_folder(root, pin)
    cut = find_cached_research_cut(directory, pin)
    if cut is None and export_root is not None and allow_export:
        # Library previews and frame reads may use verified exports without copying.
        revisioned = export_root / f"{directory.parent.name}-v{directory.name}"
        if revisioned.exists() or revisioned.is_symlink():
            require_revision = True
            cut = (
                copy_cut(revisioned, pin, directory, require_revision=True)
                if materialize
                else revisioned
            )
        else:
            candidate = export_root / directory.parent.name
            if candidate.exists() and (
                not require_revision
                or revision_matches(read_cut_manifest(candidate, pin), pin)
            ):
                cut = (
                    copy_cut(
                        candidate, pin, directory, require_revision=require_revision
                    )
                    if materialize
                    else candidate
                )
    if cut is None:
        raise FileNotFoundError("Verified project cut is missing")
    return cut, require_revision


def resolve(
    root: Path,
    export_root: Path | None,
    request: dict[str, Any],
    cancel: threading.Event | None = None,
) -> None:
    tools = MediaTools(cancel=cancel)
    tools.check_cancel()
    pin = request["pin"]
    action = request["action"]
    cut, require_revision = select_cut_source(
        root,
        export_root,
        pin,
        allow_export=action
        in {"resolve", "frame", "library_frame", "library_preview", "library_segment"},
        materialize=action == "resolve" and request["materialize"],
        require_revision=request.get("requireRevision") is True,
    )
    row = {
        "id": request["rowId"],
        "payload": {"payloadId": request["payloadId"]},
        "researchClip": pin,
        "visualOnlyTiming": {"kind": "visual_only"},
    }
    receipt = request.get("receipt")
    if receipt is not None:
        reused = reuse_geometry(cut, pin, receipt, require_revision=require_revision)
        tools.check_cancel()
        if reused is not None:
            if action == "resolve":
                print(json.dumps({"receiptCurrent": True}))
                return
            source, geometry, binding = reused
            _read_media(request, source, geometry, binding, tools)
            return
        if action != "resolve":
            raise StaleReceiptError
    manifest_hash = cut_manifest_hash(cut, pin)
    source, media, descriptor = bind_research_cut(
        row, cut, tools, require_revision=require_revision
    )
    tools.check_cancel()
    if request["action"] == "resolve":
        timing: Json = {}
        if request.get("includeTranscriptClock"):
            clock, verified_offset = verified_presentation_clock(cut, pin, media)
            timing = {"transcriptClock": clock, "audioStartOffset": verified_offset}
        if request.get("includeReceipt"):
            if cut_manifest_hash(cut, pin) != manifest_hash:
                raise ValueError("Research cut manifest changed during inspection")
            timing["receipt"] = geometry_receipt(cut_geometry(media, manifest_hash))
        result = {
            "binding": row["frameBinding"],
            "sourceFrameMap": descriptor["sourceFrameMap"],
            "descriptor": descriptor,
            **timing,
        }
        if request.get("includeDisplaySize"):
            result["displaySize"] = {
                "width": media.video["width"],
                "height": media.video["height"],
            }
        tools.check_cancel()
        print(json.dumps(result))
        return
    geometry = cut_geometry(media, manifest_hash)
    _read_media(request, source, geometry, row["frameBinding"], tools)


def _read_media(
    request: dict[str, Any],
    source: Path,
    geometry: CutGeometry,
    binding: Json,
    tools: MediaTools,
) -> None:
    """Write one frame or range of the verified cut to standard output."""
    action = request["action"]
    if binding != request["binding"]:
        raise ValueError("Saved binding differs from verified cut")
    start, end = request["startFrame"], request["endFrame"]
    if not 0 <= start < end <= geometry.frame_count:
        raise ValueError("Preview is outside verified frames")

    if action == "library_segment" and end - start > math.ceil(
        geometry.rate * LIBRARY_SEGMENT_SECONDS
    ):
        raise ValueError("Library segment exceeds verified frame limit")

    # FFmpeg opens only a private copy whose bytes matched the verified cut.
    with tempfile.TemporaryDirectory(prefix="vera-research-preview-") as staging:
        path = Path(staging).resolve(strict=True) / "cut.mp4"
        shutil.copyfile(source, path)
        if hash_file(path) != geometry.content_hash.removeprefix("sha256:"):
            raise ValueError("Cut changed before preview")
        tools.check_cancel()
        if action in {"frame", "library_frame"}:
            command = frame_command(
                path, geometry, start, library=action == "library_frame"
            )
            if action == "library_frame":
                image = tools.run(command, timeout=90)
                tools.check_cancel()
                sys.stdout.buffer.write(image)
            else:
                subprocess.run(command, check=True, timeout=90)
            return
        output = path.with_name("preview.mp4")
        command = preview_command(
            path, output, geometry, start, end, bounded=action == "library_segment"
        )
        if action in {"library_preview", "library_segment"}:
            tools.run(command, timeout=90)
        else:
            subprocess.run(command, check=True, timeout=90)
        tools.check_cancel()
        if (
            action == "library_segment"
            and output.stat().st_size > LIBRARY_SEGMENT_MAX_BYTES
        ):
            raise ValueError("Library segment exceeds verified byte limit")
        if (
            action == "library_segment"
            and _segment_frames(output, tools) != end - start
        ):
            raise ValueError("Library segment does not hold its exact frames")
        with output.open("rb") as stream:
            shutil.copyfileobj(stream, sys.stdout.buffer)


def saved_clip_audio_duration(root: Path, request: dict[str, Any]) -> dict[str, int]:
    """Verify a saved clip's PCM independently of prepared narration geometry."""
    document = request["document"]
    spans = [
        span
        for span in document.get("rowAudioSpans", [])
        if span["id"] == request["cueId"]
    ]
    if len(spans) != 1 or not spans[0]["source"].get("researchClipAudio"):
        raise BuildJobError("Choose one saved logged clip audio cue")
    scoped = {**document, "rowAudioSpans": spans}
    paths: dict[str, Any] = {}
    locate_research_music(scoped, root, paths)
    resolved = resolve_music_bindings(
        scoped, {"roles": {"sourceAudioTrackIds": []}, "tracks": []}, paths
    )
    binding = resolved.dependencies["musicBindings"][0]
    if binding["status"] != "ready" or binding["sampleRate"] != 48000:
        raise BuildJobError("Verified logged clip audio is unavailable")
    return {"durationSamples": binding["durationSamples"]}


def music_settings_inputs(root: Path, request: dict[str, Any]) -> dict[str, Any]:
    """Reconcile only current saved cues against verified prepared timing and WAVs.

    A project that was never built has no prepared timing. The host then sends its
    own estimate; every sound file is still found and verified the same way.
    """
    document = request["document"]
    if "preparedInputs" not in request:
        estimated = request["estimatedTiming"]
        freeze_row_audio_treatment(estimated, DEFAULT_ROW_AUDIO_TREATMENT)
        return _current_audio_inputs(root, request, estimated, {})
    directory = Path(request["preparedInputs"])
    basis = json.loads((directory / "script.json").read_text())
    deps = json.loads((directory / "compiler-dependencies.json").read_text())
    paths = json.loads((directory / "media-paths.json").read_text())
    if (
        basis["id"] != document["id"]
        or basis["projectId"] != document["projectId"]
        or basis["activeDraft"]["blocks"] != document["activeDraft"]["blocks"]
        or deps["document"]["documentId"] != document["id"]
        or deps["document"]["projectId"] != document["projectId"]
        or deps["authoringDefaults"]["visualOnlyStillDurationMs"] != request["holdMs"]
    ):
        raise BuildJobError("Prepared timing no longer matches the saved script")
    active = {
        row["id"]
        for row in document["activeDraft"]["blocks"]
        if row["type"] == "narration" and row["state"] == "active"
    }
    for timing in deps["narrationTimingMaps"] + deps.get(
        "narrationBoundaryEvidence", []
    ):
        if timing["blockId"] not in active:
            continue
        audio = Path(paths[f"source:{timing['narrationAssetId']}"])
        if (
            not audio.is_absolute()
            or "sha256:" + hash_file(audio) != timing["audioHash"]
        ):
            raise BuildJobError("Prepared narration audio changed")
    current_ids = {span["id"] for span in document.get("rowAudioSpans", [])}
    deps["musicBindings"] = [
        binding
        for binding in deps.get("musicBindings", [])
        if binding["spanId"] in current_ids
    ]
    return _current_audio_inputs(root, request, deps, paths)


def _current_audio_inputs(
    root: Path, request: dict[str, Any], deps: dict[str, Any], paths: dict[str, Any]
) -> dict[str, Any]:
    """Verify every saved cue's project artifact and add its exact length."""
    document = request["document"]
    locate_research_music(document, root, paths)
    if "lowDb" in request:
        low_db = request["lowDb"]
        if (
            type(low_db) not in {int, float}
            or not math.isfinite(low_db)
            or not -60 <= low_db <= 0
        ):
            raise BuildJobError("Invalid Low attenuation")
        deps["rowAudioLowAttenuationDb"] = low_db
    return resolve_music_bindings(document, deps, paths).dependencies


def _saved_audio_path(root: Path, request: dict[str, Any]) -> tuple[Path, str]:
    """Locate one saved occurrence's exact project artifact and its saved hash."""
    document = request["document"]
    spans = [
        span
        for span in document.get("rowAudioSpans", [])
        if span["id"] == request["cueId"]
    ]
    if len(spans) != 1:
        raise BuildJobError("Choose one saved audio cue")
    span = spans[0]
    source = span["source"]
    scoped = {**document, "rowAudioSpans": spans}
    paths: dict[str, Any] = {}
    if "preparedInputs" in request:
        directory = Path(request["preparedInputs"])
        paths = json.loads((directory / "media-paths.json").read_text())
    locate_research_music(scoped, root, paths)
    key = f"event:{music_event_id(document['id'], span['id'], source['artifactId'])}"
    if key not in paths:
        raise BuildJobError("Verified audio locator is unavailable")
    return _plain_music_path(paths[key]), source["contentHash"]


@contextmanager
def _saved_audio_wav(path: Path, content_hash: str) -> Iterator[wave.Wave_read]:
    """Read PCM and hash the same descriptor, so the bytes read are the saved ones."""
    descriptor = os.open(
        path, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0)
    )
    with os.fdopen(descriptor, "rb") as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode):
            raise BuildJobError("Audio preview requires a regular file")
        try:
            with wave.open(stream, "rb") as wav:
                if (
                    wav.getnchannels(),
                    wav.getsampwidth(),
                    wav.getframerate(),
                    wav.getcomptype(),
                ) != (1, 2, 48000, "NONE"):
                    raise BuildJobError("Verified audio preview bounds changed")
                yield wav
        except (wave.Error, EOFError) as error:
            raise BuildJobError("Verified audio preview is not PCM") from error
        stream.seek(0)
        digest = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
        after = os.fstat(stream.fileno())
        if (
            digest != content_hash
            or (before.st_ino, before.st_dev, before.st_size, before.st_mtime_ns)
            != (after.st_ino, after.st_dev, after.st_size, after.st_mtime_ns)
            or (path.stat().st_ino, path.stat().st_dev)
            != (before.st_ino, before.st_dev)
        ):
            raise BuildJobError("Verified audio preview bytes changed")


def _pcm_samples(pcm: bytes) -> array[int]:
    samples = array("h")
    samples.frombytes(pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    return samples


def saved_audio_peaks(root: Path, request: dict[str, Any]) -> bytes:
    """Lowest and highest level of each 1/480 s of the whole source, as signed bytes.

    The panel draws its waveform from these. They stay small however long the
    source is, and they show the file itself, before the cue's level and fades.
    """
    path, content_hash = _saved_audio_path(root, request)
    peaks = array("b")
    with _saved_audio_wav(path, content_hash) as wav:
        if wav.getnframes() // PEAK_SAMPLES * 2 > LIBRARY_SEGMENT_MAX_BYTES:
            raise BuildJobError("Audio waveform exceeds the worker response limit")
        while pcm := wav.readframes(PEAK_SAMPLES * 4096):
            samples = _pcm_samples(pcm)
            for start in range(0, len(samples), PEAK_SAMPLES):
                window = samples[start : start + PEAK_SAMPLES]
                peaks.append(max(-127, round(min(window) * 127 / 32768)))
                peaks.append(min(127, round(max(window) * 127 / 32767)))
    return peaks.tobytes()


def saved_audio_range_preview(root: Path, request: dict[str, Any]) -> bytes:
    """Render a compiler-verified occurrence, not a caller-selected file or URL.

    The host supplies the delivered frame range and mix values. Re-read and
    hash the exact project artifact on the same descriptor as the PCM slice.
    """
    path, content_hash = _saved_audio_path(root, request)
    geometry = request["geometry"]
    rate = Fraction(
        geometry["frameRate"]["numerator"], geometry["frameRate"]["denominator"]
    )
    first, last = preview_audio_bounds(
        geometry["sourceRange"]["startFrame"],
        geometry["sourceRange"]["endFrame"],
        rate,
        48000,
    )
    count = last - first
    if count <= 0 or count * 2 + 44 > LIBRARY_SEGMENT_MAX_BYTES:
        raise BuildJobError("Audio preview exceeds the worker response limit")
    gain = geometry["gainDb"]
    fades = [geometry["fadeInFrames"], geometry["fadeOutFrames"]]
    if (
        type(gain) not in {int, float}
        or not math.isfinite(gain)
        or not -60 <= gain <= 0
        or any(type(value) is not int or value < 0 for value in fades)
    ):
        raise BuildJobError("Invalid verified audio mix")
    fade_in, fade_out = (min(count, math.ceil(value * 48000 / rate)) for value in fades)
    with _saved_audio_wav(path, content_hash) as wav:
        if last > wav.getnframes():
            raise BuildJobError("Verified audio preview bounds changed")
        wav.setpos(first)
        pcm = wav.readframes(count)
    if len(pcm) != count * 2:
        raise BuildJobError("Verified audio preview bytes changed")
    samples = _pcm_samples(pcm)
    amplitude = 10 ** (gain / 20)
    for i, sample in enumerate(samples):
        ramp = min(
            1.0,
            i / fade_in if fade_in else 1.0,
            (count - 1 - i) / fade_out if fade_out else 1.0,
        )
        samples[i] = round(sample * amplitude * ramp)
    if sys.byteorder != "little":
        samples.byteswap()
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(48000)
        wav.writeframes(samples.tobytes())
    return output.getvalue()


def main() -> int:
    try:
        stream = sys.stdin.buffer
        request = json.loads(stream.readline())
        root = Path(sys.argv[1])
        if request["action"] == "prepare_music":
            print(json.dumps(prepare_selection(root, request, stream)))
        elif request["action"] == "prepare_clip_audio":
            if len(sys.argv) != 3:
                raise ValueError("Research cut export root is unavailable")

            def current_bearer() -> str:
                print("request-research-credential", file=sys.stderr, flush=True)
                credential = json.loads(stream.readline(8192))
                if credential.get("denied") is True:
                    raise ResearchCutAuthorizationError(
                        "Private Research access was refused."
                    )
                if not isinstance(credential.get("bearer"), str):
                    raise ValueError("Private Research credential is unavailable")
                return cast(str, credential["bearer"])

            private_origin = request.get("privateResearchOrigin")
            print(
                json.dumps(
                    prepare_clip_audio(
                        root,
                        Path(sys.argv[2]),
                        request,
                        catalog_origin=private_origin
                        if private_origin is not None
                        else os.environ.get(
                            "VERA_RESEARCH_URL", DEFAULT_CATALOG_ORIGIN
                        ),
                        research_origin=private_origin
                        if private_origin is not None
                        else DEFAULT_RESEARCH_ORIGIN,
                        bearer=current_bearer if private_origin is not None else None,
                    )
                )
            )
        elif request["action"] == "music_settings_inputs":
            print(json.dumps(music_settings_inputs(root, request)))
        elif request["action"] == "saved_clip_audio_duration":
            print(json.dumps(saved_clip_audio_duration(root, request)))
        elif request["action"] == "saved_audio_peaks":
            sys.stdout.buffer.write(saved_audio_peaks(root, request))
        elif request["action"] == "saved_audio_range_preview":
            sys.stdout.buffer.write(saved_audio_range_preview(root, request))
        else:
            cancel = None
            # Library, resolve and clock reads use cooperative cancellation.
            # Existing occurrence preview/audio actions retain their process semantics.
            if request["action"] in {
                "resolve",
                "read_cut_clock",
                "library_frame",
                "library_preview",
                "library_segment",
            }:
                cancellation = threading.Event()
                cancel = cancellation

                def stop(_signum: int, _frame: Any) -> None:
                    cancellation.set()

                signal.signal(signal.SIGTERM, stop)
            if request["action"] == "read_cut_clock":
                read_cut_clock(root, request, cancel)
            else:
                resolve(
                    root,
                    Path(sys.argv[2]) if len(sys.argv) == 3 else None,
                    request,
                    cancel,
                )
    except ResearchCutAuthorizationError:
        return 5
    except StaleReceiptError:
        return 6
    except ResearchCutBusyError:
        return 7
    except FileNotFoundError:
        return 3
    except (
        BuildJobError,
        MediaPreparationError,
        ValueError,
        OSError,
        subprocess.SubprocessError,
    ):
        return 4
    return 0


if __name__ == "__main__":
    sys.exit(main())
