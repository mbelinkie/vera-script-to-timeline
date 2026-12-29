"""One step of a presenter import (#1966). Synthetic media; no speech engines."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest
import vera_timeline_agent.presenter_import as pi
from vera_timeline_agent.media_preparation_support import file_hash
from vera_word_timing.ports import PortRefusal

Json = dict[str, Any]
ROOT = Path(__file__).resolve().parents[1]
NOISE = "anoisesrc=d=3:r=48000:a=0.3:seed=5"


def _ffmpeg(*args: str | Path) -> None:
    subprocess.run(["ffmpeg", "-v", "error", *args], check=True)


# What a camera writes and ffmpeg's test picture lacks.
COLOUR = (
    *("-colorspace", "bt709", "-color_primaries", "bt709"),
    *("-color_trc", "bt709", "-color_range", "tv"),
)


def _clip(path: Path, *extra: str) -> Path:
    picture = "color=s=64x36:r=25:d=3"
    _ffmpeg(
        *("-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", NOISE),
        *("-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le"),
        *extra,
        path,
    )
    return path


def _step(action: str, path: Path, **more: Any) -> tuple[Json, list[Json]]:
    events: list[Json] = []
    request = {"action": action, "path": str(path), **more}
    return pi.run_step(request, events.append), events


def test_check_says_what_a_file_is(tmp_path: Path) -> None:
    clip = _clip(tmp_path / "A001.mov")
    found, _ = _step("check", clip)
    assert found["event"] == "result" and found["kind"] == "clip"
    assert found["durationMs"] == pytest.approx(3000, abs=40)
    assert (found["shotOn"], found["shotAt"]) == (None, None)
    sound = tmp_path / "ZOOM.wav"
    _ffmpeg("-f", "lavfi", "-i", NOISE, sound)
    assert _step("check", sound)[0]["kind"] == "sound"


@pytest.mark.parametrize(
    ("stated", "expected"),
    [
        ("2026-12-14T23:30:05-0500", ("2026-12-14", "23:30:05")),
        ("2026-12-14T23:30:05Z", (None, None)),  # whose day this was is unknown
        ("yesterday", (None, None)),
    ],
)
def test_only_a_stated_local_shoot_time_is_used(
    stated: str, expected: tuple[str | None, str | None]
) -> None:
    assert pi._shot({"com.apple.quicktime.creationdate": stated}) == expected
    assert pi._shot({"creation_time": stated}) == (None, None)


def test_a_file_that_cannot_be_used_is_a_code_without_its_path(tmp_path: Path) -> None:
    damaged = tmp_path / "damaged.mov"
    damaged.write_text("not a recording")
    silent = tmp_path / "silent.mov"
    _ffmpeg("-f", "lavfi", "-i", "color=s=64x36:r=25:d=1", silent)
    for path, code in (
        (tmp_path / "gone.mov", "missing"),
        (damaged, "unreadable"),
        (silent, "no_sound"),
    ):
        assert _step("check", path)[0] == {"event": "refused", "code": code}


@pytest.mark.slow
def test_previews_are_made_once_and_the_original_is_untouched(tmp_path: Path) -> None:
    clip = _clip(tmp_path / "A001.mov", *COLOUR)
    before = (clip.stat().st_mtime_ns, clip.read_bytes())
    facts, _ = _step("check", clip)
    folder, cache = tmp_path / "file", tmp_path / "previews"
    folder.mkdir()
    more = {
        **{k: facts[k] for k in ("sha256", "kind", "videoStream", "audioStream")},
        "cache": str(cache),
        "folder": str(folder),
    }
    made, events = _step("prepare", clip, **more)
    assert made["event"] == "result", made
    assert [e["step"] for e in events] == [1, 2, 3, 4]
    names = [made["previews"][stage] for stage in ("proxy", "audio", "waveform")]
    assert all((cache / name).is_file() for name in names)
    times = {p: p.stat().st_mtime_ns for p in cache.rglob("*.wav")}
    assert _step("prepare", clip, **more)[0] == made
    assert {p: p.stat().st_mtime_ns for p in cache.rglob("*.wav")} == times
    assert (clip.stat().st_mtime_ns, clip.read_bytes()) == before
    wrong, _ = _step("prepare", clip, **{**more, "sha256": "sha256:" + "0" * 64})
    assert wrong == {"event": "refused", "code": "changed"}


def test_sound_on_its_own_gets_a_preview_too(tmp_path: Path) -> None:
    sound = tmp_path / "ZOOM.wav"
    _ffmpeg("-f", "lavfi", "-i", NOISE, "-ar", "96000", sound)
    facts, _ = _step("check", sound)
    more = {"sha256": facts["sha256"], "kind": "sound", "cache": str(tmp_path / "p")}
    made, _ = _step("prepare", sound, **more)
    waveform = json.loads((tmp_path / "p" / made["previews"]["waveform"]).read_text())
    assert waveform["sampleRate"] == 48000 and len(waveform["peaks"]) == 30
    # Only the small version is kept: the samples would be a copy of the original.
    kept = {p.name for p in (tmp_path / "p").rglob("*") if p.is_file()}
    assert kept == {"audio.m4a", "waveform.json", "receipt.json"}
    folder = (tmp_path / "p" / made["previews"]["audio"]).parent
    receipt = json.loads((folder / "receipt.json").read_bytes())
    assert receipt["sourceHash"] == facts["sha256"]
    assert receipt["sampleRate"] == 48000
    assert receipt["sampleCount"] == waveform["frameCount"]
    for name, artifact in receipt["artifacts"].items():
        path = folder / name
        assert artifact == {
            "name": name,
            "contentHash": file_hash(path),
            "sizeBytes": path.stat().st_size,
        }


def test_a_clip_without_a_preview_still_goes_on(tmp_path: Path) -> None:
    clip = _clip(tmp_path / "A001.mov")
    facts, _ = _step("check", clip)
    keys = ("sha256", "kind", "videoStream", "audioStream")
    more = {**{k: facts[k] for k in keys}, "folder": str(tmp_path)}
    made, _ = _step("prepare", clip, **more, cache=str(tmp_path / "p"))
    assert made["event"] == "result" and made["previews"] is None
    assert made["previewProblem"] == "unsupported_profile"


def test_an_uneven_frame_rate_is_named(tmp_path: Path) -> None:
    clip = _clip(
        tmp_path / "phone.mov",
        *("-vf", "select='not(eq(mod(n,7),3))'", "-fps_mode", "vfr"),
    )
    facts, _ = _step("check", clip)
    made, _ = _step(
        "prepare",
        clip,
        **{k: facts[k] for k in ("sha256", "kind", "videoStream", "audioStream")},
        cache=str(tmp_path / "p"),
        folder=str(tmp_path),
    )
    assert made == {"event": "refused", "code": "uneven_frame_rate"}


def test_missing_speech_engines_are_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clip = tmp_path / "A001.mov"
    clip.write_text("x")

    def refuse(*args: Any, **kw: Any) -> Any:
        assert kw["offset_s"] == 0.48 and kw["separate_audio"] == clip
        raise PortRefusal("recognizer", "runtime-missing", f"{clip} is private")

    monkeypatch.setattr(pi, "find_readings", refuse)
    found, _ = _step(
        "find",
        clip,
        folder=str(tmp_path),
        script="script.json",
        sound={"path": str(clip), "sha256": "", "offsetMs": 480},
        frameRate=None,
        shotOn=None,
        shotAt=None,
    )
    assert found == {"event": "refused", "code": "engine_missing"}


def test_closing_its_input_stops_everything_it_started(tmp_path: Path) -> None:
    """Including an engine in a process group of its own, whose child it is not."""
    note = tmp_path / "pids"
    script = f"""
import subprocess, sys
import vera_timeline_agent.presenter_import as pi
def wait(request, reply):
    subprocess.run(["sh", "-c", "sleep 300 & echo $! $$ > {note}; wait"],
                   start_new_session=True)
    return {{}}
pi.STEPS["check"] = wait
sys.exit(pi.main())
"""
    with subprocess.Popen(
        [sys.executable, "-c", script],
        cwd=ROOT,
        env={**os.environ, "PYTHONPATH": str(ROOT / "python")},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as worker:
        assert worker.stdin is not None
        worker.stdin.write(b'{"action": "check", "path": "x"}\n')
        worker.stdin.flush()
        deadline = time.monotonic() + 30
        while not (note.exists() and note.read_text().endswith("\n")):
            assert time.monotonic() < deadline
            time.sleep(0.05)
        started = [int(pid) for pid in note.read_text().split()]
        worker.stdin.close()
        assert worker.wait(timeout=15) == 130
    for pid in started:
        state = subprocess.run(
            ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True
        ).stdout.strip()
        assert not state or state.startswith("Z")  # ended, perhaps not yet collected
