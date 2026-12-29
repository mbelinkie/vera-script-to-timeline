"""One step of importing one presenter recording, for the local host (#1966).

    python -m vera_timeline_agent.presenter_import

The host (`packages/project-service-host/src/presenter-import.ts`) keeps the
list of files and decides what to do next. It starts this once for each step,
writes one JSON request line and then holds standard input open: when that
closes, because someone pressed Cancel or the host stopped, everything started
here is stopped too, including the speech engines.

Originals are only ever read. Everything written goes in the folders the host
names. Replies are JSON lines: `progress`, then one `result` or `refused`. They
carry codes, never file paths or a tool's own words; those stay in the log the
host keeps beside the file.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import Any, cast

from vera_word_timing.artifacts import file_hash
from vera_word_timing.ports import PortRefusal

from vera_timeline_agent.media_preparation import MediaPreparationError, MediaTools
from vera_timeline_agent.presenter_pairing import pair_files
from vera_timeline_agent.presenter_readings import find_readings
from vera_timeline_agent.presenter_takes import TakesError, run_tool
from vera_timeline_agent.review_ingest import REVIEW_STAGES
from vera_timeline_agent.review_proxy import (
    ReviewProfile,
    _artifact_record,
    _read_audio_peaks,
    inspect_review_source,
    run_review_stage,
)

Json = dict[str, Any]
Reply = Callable[[Json], None]
# A long recording outlasts the ordinary limits (ten minutes for a preview, thirty
# for a speech engine). Cancel is what stops a step that has hung.
TOOL_TIMEOUT_S = 12 * 60 * 60
STOP_GRACE_S = 5.0


class Refused(Exception):
    """A reason this file cannot go on, as a code the host has words for."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class _LongTools(MediaTools):
    def run(self, command: list[str], *, timeout: float = 600) -> bytes:
        return super().run(command, timeout=max(timeout, TOOL_TIMEOUT_S))


def _present(path: Path) -> Path:
    if not path.is_file():
        raise Refused("missing")
    return path


def _unchanged(path: Path, sha256: str) -> None:
    if file_hash(_present(path)) != sha256:
        raise Refused("changed")


# --------------------------------------------------------------------------
# Steps


def _shot(tags: Json) -> tuple[str | None, str | None]:
    """The shoot date and time, only where the file states them unmistakably.

    Apple's tag gives the camera's own local time with its offset. The common
    `creation_time` is meant to be UTC, but many cameras write local time
    there, so it cannot say which day it was and is not used.
    """
    stated = re.fullmatch(
        r"(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?"
        r"[+-]\d{2}:?\d{2}",
        str(tags.get("com.apple.quicktime.creationdate", "")),
    )
    return (stated[1], stated[2]) if stated else (None, None)


def check(request: Json, reply: Reply) -> Json:
    """What the file is. The hash comes first: it is the recording's identity."""
    path = _present(Path(request["path"]))
    sha256 = file_hash(path)
    probe = json.loads(
        run_tool(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration:format_tags:stream=index,codec_type,duration"
                ":stream_disposition=attached_pic",
                "-of",
                "json",
                str(path),
            ]
        )
    )
    streams = probe.get("streams", [])
    pictures = [
        s
        for s in streams
        if s.get("codec_type") == "video"
        and not s.get("disposition", {}).get("attached_pic")  # cover art
    ]
    sounds = [s for s in streams if s.get("codec_type") == "audio"]
    if not sounds:
        # A recording without any sound has no takes to find.
        raise Refused("no_sound" if pictures else "not_media")
    main = (pictures or sounds)[0]
    try:
        seconds = float(main.get("duration") or probe["format"]["duration"])
    except (KeyError, ValueError) as error:
        raise Refused("unreadable") from error
    if seconds <= 0:
        raise Refused("unreadable")
    shot_on, shot_at = _shot(probe.get("format", {}).get("tags", {}))
    return {
        "sha256": sha256,
        "byteSize": path.stat().st_size,
        "kind": "clip" if pictures else "sound",
        "durationMs": round(seconds * 1000, 3),
        "videoStream": pictures[0]["index"] if pictures else None,
        "audioStream": sounds[0]["index"],
        "shotOn": shot_on,
        "shotAt": shot_at,
    }


def _sound_preview(source: Path, sha256: str, cache: Path, pending_prefix: str) -> Json:
    """A small listening version. Plain samples would be the original again."""
    # The earlier cache did not record the hashes of its derivatives. Make a
    # new verified bundle from the source instead of trusting those bytes.
    folder = cache / "sound" / (sha256.removeprefix("sha256:") + "-v2")
    if not folder.is_dir():
        folder.parent.mkdir(parents=True, exist_ok=True)
        # Built aside and moved into place, so a folder here is always whole.
        pending = Path(tempfile.mkdtemp(prefix=pending_prefix, dir=folder.parent))
        try:
            wav = pending / "samples.wav"
            run_tool(
                [
                    *("ffmpeg", "-v", "error", "-nostdin", "-i", str(source)),
                    *("-map", "0:a:0", "-c:a", "pcm_s16le", "-ar", "48000"),
                    *("-af", "aformat=channel_layouts=mono|stereo"),
                    *("-map_metadata", "-1", "-f", "wav", str(wav)),
                ]
            )
            waveform = _read_audio_peaks(wav)
            (pending / "waveform.json").write_text(json.dumps(waveform))
            run_tool(
                [
                    *("ffmpeg", "-v", "error", "-nostdin", "-i", str(wav)),
                    *("-c:a", "aac", "-b:a", "128k", str(pending / "audio.m4a")),
                ]
            )
            wav.unlink()
            (pending / "receipt.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "sourceHash": sha256,
                        "sampleRate": waveform["sampleRate"],
                        "sampleCount": waveform["frameCount"],
                        "artifacts": {
                            name: _artifact_record(pending / name)
                            for name in ("audio.m4a", "waveform.json")
                        },
                    }
                )
            )
            _unchanged(source, sha256)
            os.rename(pending, folder)
        finally:
            shutil.rmtree(pending, ignore_errors=True)
    return {
        "audio": str((folder / "audio.m4a").relative_to(cache)),
        "waveform": str((folder / "waveform.json").relative_to(cache)),
    }


def _evenly_timed(path: Path, stream: int) -> bool:
    """Whether frame N is always shown at N / rate. Cuts are counted in frames,
    so in a recording where that is not true they would land in the wrong place."""
    probe = json.loads(
        run_tool(
            [
                *("ffprobe", "-v", "error", "-select_streams", str(stream)),
                *("-show_entries", "stream=r_frame_rate,time_base:packet=pts"),
                *("-of", "json", str(path)),
            ]
        )
    )
    (video,) = probe["streams"]
    rate, tick = Fraction(video["r_frame_rate"]), Fraction(video["time_base"])
    times = sorted(p["pts"] for p in probe["packets"] if "pts" in p)
    # One tick either way is rounding in the file's own clock.
    return len(times) == len(probe["packets"]) and all(
        abs((pts - times[0]) * tick - n / rate) <= tick for n, pts in enumerate(times)
    )


def prepare(request: Json, reply: Reply) -> Json:
    """Previews. Finished ones are verified and used again, never remade.

    A picture the preview maker cannot take, such as one with no colour details,
    still has takes to find. Then there is no preview, and the reason is given.
    """
    path, cache = _present(Path(request["path"])), Path(request["cache"])
    sha256 = request["sha256"]
    owner = request.get("pendingPrefix")
    pending_prefix = f"{owner}{os.getpid()}-" if owner else ".pending-"
    if request["kind"] == "sound":
        _unchanged(path, sha256)
        previews = _sound_preview(path, sha256, cache, pending_prefix)
        _unchanged(path, sha256)
        return {"previews": previews, "previewProblem": None}
    if not _evenly_timed(path, request["videoStream"]):
        raise Refused("uneven_frame_rate")
    try:
        previews = _clip_previews(path, request, cache, reply, pending_prefix)
    except MediaPreparationError as error:
        if error.code in _PREVIEW_CODES:
            raise
        traceback.print_exc()
        return {"previews": None, "previewProblem": error.code}
    return {"previews": previews, "previewProblem": None}


def _clip_previews(
    path: Path, request: Json, cache: Path, reply: Reply, pending_prefix: str
) -> Json:
    steps = len(REVIEW_STAGES) + 1
    progress = {"event": "progress", "stage": "preparing", "steps": steps}
    reply({**progress, "step": 1})
    source = inspect_review_source(
        path,
        profile=ReviewProfile(mode="always"),
        video_stream_index=request["videoStream"],
        audio_stream_index=request["audioStream"],
        tools=_LongTools(),
    )
    if source.inspection.content_hash != request["sha256"]:
        raise Refused("changed")
    previews: Json = {}
    for number, stage in enumerate(REVIEW_STAGES, 2):
        reply({**progress, "step": number})
        done = run_review_stage(
            source,
            stage,
            cache_root=cache,
            pending_prefix=pending_prefix,
            # Named by content: the maker refuses to replace another file's record.
            output_path=Path(request["folder"])
            / f"private-preview-{request['sha256'][7:23]}-{stage}.json",
        )
        artifact = done.artifact_path
        previews[stage] = artifact and str(artifact.relative_to(cache.resolve()))
    return previews


def pair(request: Json, reply: Reply) -> Json:
    """Which of the sound files belongs with one clip."""
    clip = _present(Path(request["path"]))
    sounds = {str(Path(s["path"])): s["fileId"] for s in request["sounds"]}
    found = pair_files([clip, *map(Path, sounds)])
    if not found.clips:
        raise Refused("unreadable")
    (pairing,) = found.clips
    chosen = pairing.chosen
    return {
        "state": "not_needed" if pairing.state == "unpaired" else pairing.state,
        "soundId": chosen and sounds[chosen.sound],
        "offsetMs": None
        if chosen is None or chosen.offset_s is None
        else chosen.offset_s * 1000,
        "reason": chosen and chosen.problem,
        "frameRate": f"{pairing.fps[0]}/{pairing.fps[1]}",
        "unreadableSoundIds": [
            sounds[str(file.path)]
            for file in found.unreadable
            if str(file.path) in sounds
        ],
    }


def find(request: Json, reply: Reply) -> Json:
    """Every take's reading of every sentence, left in the folder as a file."""
    path, folder = _present(Path(request["path"])), Path(request["folder"])
    sound = request["sound"]
    if sound is not None:
        _present(Path(sound["path"]))
    # Whatever an interrupted run left here is not evidence of anything.
    out = folder / "finding"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    submission = find_readings(
        path,
        Path(request["script"]),
        out,
        separate_audio=sound and Path(sound["path"]),
        offset_s=sound and sound["offsetMs"] / 1000,
        frame_rate=request["frameRate"],
        shot_on=request["shotOn"],
        shot_at=request["shotAt"],
        engine_timeout_s=TOOL_TIMEOUT_S,
        progress=lambda e: reply(e) if e["event"] == "progress" else None,
    )
    (recording,) = cast(list[Json], submission["recordings"])
    separate = recording["separateSound"]
    if recording["file"]["sha256"] != request["sha256"] or (
        sound is not None and separate["sha256"] != sound["sha256"]
    ):
        raise Refused("changed")
    for name in ("analysis-notes.json", "presenter-analysis.json"):
        os.replace(out / name, folder / name)
    shutil.rmtree(out, ignore_errors=True)  # sound made for the engines
    return {"takes": len(submission["takes"])}


STEPS: dict[str, Callable[[Json, Reply], Json]] = {
    "check": check,
    "prepare": prepare,
    "pair": pair,
    "find": find,
}
# The preview maker's reasons that stop the file, not only its preview.
_PREVIEW_CODES = {
    "changed_media": "changed",
    "missing_media": "missing",
    "tool_unavailable": "tools_missing",
    "unsupported_tools": "tools_missing",
}


def run_step(request: Json, reply: Reply) -> Json:
    """The step's result, or why there is none. Details go to the log only."""
    action = request["action"]
    originals = [request["path"]]
    if request.get("sound"):
        originals.append(request["sound"]["path"])
    try:
        return {"event": "result", **STEPS[action](request, reply)}
    except Refused as error:
        code = error.code
    except PortRefusal as error:
        traceback.print_exc()
        code = "engine_missing" if error.code == "runtime-missing" else "engine_failed"
    except MediaPreparationError as error:
        traceback.print_exc()
        code = _PREVIEW_CODES[error.code]
    except (TakesError, OSError, ValueError):
        traceback.print_exc()
        if shutil.which("ffprobe") is None or shutil.which("ffmpeg") is None:
            code = "tools_missing"
        else:
            code = "takes_failed" if action == "find" else "unreadable"
    if code != "missing" and not all(Path(p).is_file() for p in originals):
        code = "missing"  # a disk unplugged part-way looks like a damaged file
    return {"event": "refused", "code": code}


# --------------------------------------------------------------------------
# Running as a child of the host


def _descendants(parent: int) -> list[int]:
    """Every process below this one, whatever process group it is in."""
    listing = subprocess.run(
        ["ps", "-A", "-o", "pid=,ppid=,stat="],
        capture_output=True,
        text=True,
        check=False,
    ).stdout
    children: dict[int, list[int]] = {}
    for line in listing.splitlines():
        pid, above, state = line.split()[:3]
        if not state.startswith("Z"):  # already ended
            children.setdefault(int(above), []).append(int(pid))
    found, queue = [], [parent]
    while queue:
        below = children.get(queue.pop(), [])
        found += below
        queue += below
    return found


def _running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def stop_everything() -> None:
    """End this process and all it started. The speech engines run in process
    groups of their own, so ending ours alone would leave them working."""
    deadline = time.monotonic() + STOP_GRACE_S
    told: set[int] = set()
    while True:
        new = set(_descendants(os.getpid())) - told
        for pid in new:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, signal.SIGTERM)
        told |= new
        time.sleep(0.1)
        left = {pid for pid in told if _running(pid)}
        if time.monotonic() >= deadline or not left & set(_descendants(os.getpid())):
            break
    for pid in left | set(_descendants(os.getpid())):
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.kill(pid, signal.SIGKILL)
    os._exit(130)


def _stop_when_closed(stream: int, stopping: threading.Event) -> None:
    while os.read(stream, 1024):
        pass
    stopping.set()
    stop_everything()


def main() -> int:
    # Tools started from here must not read the host's pipe or write to it.
    requests, replies = os.dup(0), os.dup(1)
    nothing = os.open(os.devnull, os.O_RDONLY)
    os.dup2(nothing, 0)
    os.dup2(2, 1)
    line = b""
    while not line.endswith(b"\n"):
        byte = os.read(requests, 1)
        if not byte:
            return 2
        line += byte
    stopping = threading.Event()
    watcher = threading.Thread(
        target=_stop_when_closed, args=(requests, stopping), daemon=True
    )
    watcher.start()

    def reply(event: Json) -> None:
        os.write(replies, (json.dumps(event) + "\n").encode())

    done = run_step(json.loads(line), reply)
    if stopping.is_set():
        watcher.join()  # it ends this process once every engine has stopped
    reply(done)
    return 0


if __name__ == "__main__":
    sys.exit(main())
