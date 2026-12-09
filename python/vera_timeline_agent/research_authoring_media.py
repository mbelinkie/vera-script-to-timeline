"""Read verified project-local Research media for the local authoring host."""

from __future__ import annotations

import json
import math
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

from .build_jobs import BuildJobError
from .build_stage_receipt import hash_file
from .media_preparation import MediaPreparationError, MediaTools
from .music_input import resolve_music_bindings
from .prep_media_research import ResearchCutAuthorizationError
from .research_cut_binding import (
    bind_research_cut,
    copy_cut,
    find_cached_research_cut,
    research_clip_folder,
    verified_transcript_clock,
    verify_cut,
)
from .research_music import locate_research_music, prepare_clip_audio, prepare_selection


def read_cut_clock(root: Path, request: dict[str, Any]) -> None:
    """Read the exact pinned cut's verified clock for a usage count.

    Only the project-local copy for this clip *version* is read. There is no
    export-root fallback (that holds the latest cut only), no copy and no
    preparation, and nothing but the binding and the optional verified
    transcript clock is returned.
    """
    pin = request["pin"]
    cut = find_cached_research_cut(research_clip_folder(root, pin), pin)
    if cut is None:
        raise FileNotFoundError("Verified project cut is missing")
    row = {
        "id": request["rowId"],
        "payload": {"payloadId": request["payloadId"]},
        "researchClip": pin,
        "visualOnlyTiming": {"kind": "visual_only"},
    }
    _, media, _ = bind_research_cut(row, cut, MediaTools())
    print(
        json.dumps(
            {
                "binding": row["frameBinding"],
                "transcriptClock": verified_transcript_clock(cut, pin, media),
            }
        )
    )


def resolve(
    root: Path,
    export_root: Path | None,
    request: dict[str, Any],
    cancel: threading.Event | None = None,
) -> None:
    tools = MediaTools(cancel=cancel)
    tools.check_cancel()
    pin = request["pin"]
    directory = research_clip_folder(root, pin)
    cut = find_cached_research_cut(directory, pin)
    if cut is None and export_root is not None and request["action"] == "resolve":
        revisioned = export_root / f"{directory.parent.name}-v{directory.name}"
        if revisioned.exists() or revisioned.is_symlink():
            verify_cut(revisioned, pin, require_revision=True)
            cut = (
                copy_cut(revisioned, pin, directory, require_revision=True)
                if request["materialize"]
                else revisioned
            )
        else:
            candidate = export_root / directory.parent.name
            if candidate.exists():
                cut = (
                    copy_cut(candidate, pin, directory)
                    if request["materialize"]
                    else candidate
                )
    if cut is None:
        raise FileNotFoundError("Verified project cut is missing")
    row = {
        "id": request["rowId"],
        "payload": {"payloadId": request["payloadId"]},
        "researchClip": pin,
        "visualOnlyTiming": {"kind": "visual_only"},
    }
    source, media, descriptor = bind_research_cut(row, cut, tools)
    tools.check_cancel()
    if request["action"] == "resolve":
        result = json.dumps(
            {
                "binding": row["frameBinding"],
                "sourceFrameMap": descriptor["sourceFrameMap"],
                "descriptor": descriptor,
                **(
                    {"transcriptClock": verified_transcript_clock(cut, pin, media)}
                    if request.get("includeTranscriptClock")
                    else {}
                ),
            }
        )
        tools.check_cancel()
        print(result)
        return
    if row["frameBinding"] != request["binding"]:
        raise ValueError("Saved binding differs from verified cut")
    start, end = request["startFrame"], request["endFrame"]
    if not 0 <= start < end <= len(media.video_frames):
        raise ValueError("Preview is outside verified frames")

    # FFmpeg opens only a private copy whose bytes matched the verified cut.
    with tempfile.TemporaryDirectory(prefix="vera-research-preview-") as staging:
        path = Path(staging).resolve(strict=True) / "cut.mp4"
        shutil.copyfile(source, path)
        if hash_file(path) != media.content_hash.removeprefix("sha256:"):
            raise ValueError("Cut changed before preview")
        if request["action"] == "frame":
            subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-nostdin",
                    "-i",
                    str(path),
                    "-vf",
                    f"select=eq(n\\,{start})",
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
                ],
                check=True,
                timeout=90,
            )
            return
        audio_origin = media.audio_origin
        if audio_origin is None or media.audio is None:
            raise ValueError("Cut has no verified audio clock")
        offset = audio_origin - media.pts_origin
        # aresample first aligns audio to video frame zero, including silence for
        # a late start. Both boundaries are computed on the decoded frame clock.
        sample_rate = int(media.audio["sample_rate"])
        audio = (
            f"asetpts=PTS-STARTPTS+({offset.numerator}/{offset.denominator})/TB,"
            "aresample=async=1:first_pts=0,"
            f"atrim=start_sample={math.ceil(start * sample_rate / media.rate)}:"
            f"end_sample={math.ceil(end * sample_rate / media.rate)},"
            "asetpts=PTS-STARTPTS"
        )
        output = path.with_name("preview.mp4")
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-i",
                str(path),
                "-vf",
                f"trim=start_frame={start}:end_frame={end},setpts=PTS-STARTPTS",
                "-af",
                audio,
                "-map",
                "0:v:0",
                "-map",
                "0:a:0",
                "-c:v",
                "libx264",
                "-threads",
                "1",
                "-bf",
                "0",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-fps_mode",
                "passthrough",
                "-movflags",
                "+faststart",
                str(output),
            ],
            check=True,
            timeout=90,
        )
        with output.open("rb") as stream:
            shutil.copyfileobj(stream, sys.stdout.buffer)


def music_settings_inputs(root: Path, request: dict[str, Any]) -> dict[str, Any]:
    """Reconcile only current saved cues against verified prepared timing and WAVs."""
    directory = Path(request["preparedInputs"])
    document = request["document"]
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
    locate_research_music(document, root, paths)
    return resolve_music_bindings(document, deps, paths).dependencies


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
            print(
                json.dumps(
                    prepare_clip_audio(
                        root,
                        Path(sys.argv[2]),
                        request,
                        catalog_origin=os.environ.get(
                            "VERA_RESEARCH_URL", "http://127.0.0.1:43111"
                        ),
                    )
                )
            )
        elif request["action"] == "music_settings_inputs":
            print(json.dumps(music_settings_inputs(root, request)))
        elif request["action"] == "read_cut_clock":
            read_cut_clock(root, request)
        else:
            cancel = None
            # Only resolve uses the cooperative probe lifecycle. The separate
            # preview/audio actions retain their existing process semantics.
            if request["action"] == "resolve":
                cancellation = threading.Event()
                cancel = cancellation

                def stop(_signum: int, _frame: Any) -> None:
                    cancellation.set()

                signal.signal(signal.SIGTERM, stop)
            resolve(
                root,
                Path(sys.argv[2]) if len(sys.argv) == 3 else None,
                request,
                cancel,
            )
    except ResearchCutAuthorizationError:
        return 5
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
