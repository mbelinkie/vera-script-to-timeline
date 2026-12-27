"""Bounded Library playback segments cut from real generated media."""

from __future__ import annotations

import hashlib
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest
import vera_timeline_agent.research_cut_binding as binder
from test_research_authoring_media import CLIP_ID, SNAPSHOT, _run, _tree
from vera_timeline_agent.media_preparation import inspect_media
from vera_timeline_agent.research_cut_binding import Json, cut_identity

pytestmark = pytest.mark.slow
COMMON = {"pin": SNAPSHOT, "rowId": CLIP_ID, "payloadId": CLIP_ID}
RATE = "24000/1001"
SECONDS_PER_FRAME = 1001 / 24000


def _package(
    exports: Path,
    *,
    frames: int = 288,
    audio: float = 12.012,
    late: float = 0,
    size: str = "160x90",
) -> Path:
    folder = exports / f"{CLIP_ID}-v3"
    folder.mkdir(parents=True)
    video, subtitle = folder / f"{CLIP_ID}.mp4", folder / f"{CLIP_ID}.en.srt"
    subprocess.run(
        [
            *("ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i"),
            f"testsrc2=size={size}:rate={RATE}",
            *("-itsoffset", str(late), "-f", "lavfi", "-i"),
            f"sine=440:r=48000:d={audio}",
            *("-frames:v", str(frames), "-vf", "scale=out_color_matrix=bt709"),
            *("-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"),
            *("-g", "48", "-color_range", "tv", "-bsf:v"),
            "h264_metadata=colour_primaries=1:transfer_characteristics=1"
            ":matrix_coefficients=1",
            *("-c:a", "aac", "-movflags", "+faststart", str(video)),
        ],
        check=True,
    )
    subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nGenerated marker\n")
    _manifest(folder)
    return folder


def _manifest(folder: Path, **extra: Any) -> None:
    files = [folder / f"{CLIP_ID}.mp4", folder / f"{CLIP_ID}.en.srt"]
    record = {
        **cut_identity(SNAPSHOT),
        "clipVersion": SNAPSHOT["clipVersion"],
        "artifacts": [
            {
                "name": path.name,
                "byteSize": path.stat().st_size,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
            for path in files
        ],
        **extra,
    }
    (folder / f"{CLIP_ID}.json").write_text(json.dumps(record))


class Library:
    """Run the actual worker entry point and keep its exact binary output."""

    def __init__(self, root: Path) -> None:
        self.media, self.exports = root / "media", root / "exports"
        self.media.mkdir()

    def call(self, action: str, **fields: Any) -> tuple[int, bytes]:
        done = subprocess.run(
            self.argv(),
            input=self.line(action, **fields),
            stdout=subprocess.PIPE,
            env=self.env(),
            check=False,
        )
        return done.returncode, done.stdout

    def argv(self) -> list[str]:
        module = "vera_timeline_agent.research_authoring_media"
        return [sys.executable, "-m", module, str(self.media), str(self.exports)]

    def line(self, action: str, **fields: Any) -> bytes:
        return json.dumps({**COMMON, "action": action, **fields}).encode() + b"\n"

    def env(self, **extra: str) -> dict[str, str]:
        source = Path(binder.__file__).parents[1]
        return {**os.environ, "PYTHONPATH": str(source), **extra}

    def describe(self) -> Json:
        code, out = self.call("resolve", materialize=False, includeReceipt=True)
        assert code == 0
        value: Json = json.loads(out)
        return value

    def media_read(self, cut: Json, action: str, start: int, end: int) -> bytes:
        fields = {"startFrame": start, "endFrame": end, "binding": cut["binding"]}
        if "receipt" in cut:
            fields["receipt"] = cut["receipt"]
        code, out = self.call(action, **fields)
        assert code == 0
        return out


def _decoded(path: Path, stream: str) -> bytes:
    raw = ("rawvideo", "gray") if stream == "v" else ("f32le", None)
    return subprocess.run(
        [
            *("ffmpeg", "-v", "error", "-i", str(path), "-map", f"0:{stream}:0"),
            *(("-fps_mode", "passthrough") if stream == "v" else ()),
            *(("-pix_fmt", raw[1]) if raw[1] else ()),
            *("-f", raw[0], "-"),
        ],
        check=True,
        stdout=subprocess.PIPE,
    ).stdout


def _difference(left: bytes, right: bytes) -> float:
    assert len(left) == len(right)
    return sum(abs(a - b) for a, b in zip(left, right, strict=True)) / len(left)


@pytest.mark.parametrize("late", [0.0, 0.25])
def test_segments_partition_the_cut_with_a_complete_soundtrack(
    tmp_path: Path, late: float
) -> None:
    library = Library(tmp_path)
    # The logged soundtrack stops half a second before the picture does.
    folder = _package(library.exports, audio=11.5 - late, late=late)
    before = _tree(tmp_path)
    source = _decoded(folder / f"{CLIP_ID}.mp4", "v")
    size, count = 160 * 90, len(source) // (160 * 90)
    cut = library.describe()
    assert cut["binding"]["loggedEndFrame"] == count == 288
    for start, end in ((0, 72), (72, 144), (216, 287), (287, 288)):
        output = tmp_path / "segment.mp4"
        output.write_bytes(library.media_read(cut, "library_segment", start, end))
        picture = _decoded(output, "v")
        assert len(picture) == (end - start) * size
        for index in {start, end - 1}:
            shown = picture[(index - start) * size :][:size]
            errors = {
                near: _difference(shown, source[near * size :][:size])
                for near in range(max(0, index - 1), min(count, index + 2))
            }
            assert min(errors, key=lambda near: errors[near]) == index
        # Every segment needs both tracks for one continuous media timeline,
        # even where the logged soundtrack has already ended.
        samples = len(_decoded(output, "a")) // 4
        assert 0 <= samples - (end - start) * 2002 < 1024
        output.unlink()
    assert _tree(tmp_path) == before


def test_a_reused_receipt_skips_the_full_proof_but_never_the_byte_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    library = Library(tmp_path)
    folder = _package(library.exports)
    cut = library.describe()
    inspected: list[Path] = []

    def inspect(path: Path, **kwargs: Any) -> Any:
        inspected.append(path)
        return inspect_media(path, **kwargs)

    monkeypatch.setattr(binder, "inspect_media", inspect)
    describe = {**COMMON, "action": "resolve", "materialize": False}
    describe |= {"includeReceipt": True, "receipt": cut["receipt"]}
    dirs = (library.media, library.exports)
    assert _run(monkeypatch, capsys, *dirs, request=describe) == (
        0,
        '{"receiptCurrent": true}\n',
    )
    assert not inspected
    segment = {**COMMON, "action": "library_segment", "startFrame": 0, "endFrame": 3}
    segment |= {"binding": cut["binding"], "receipt": cut["receipt"]}
    # Consistently re-signed manifests are still a different verified package.
    _manifest(folder, note="rewritten")
    assert _run(monkeypatch, capsys, *dirs, request=segment) == (6, "")
    assert not inspected
    code, out = _run(monkeypatch, capsys, *dirs, request=describe)
    assert code == 0 and json.loads(out)["binding"] == cut["binding"]
    assert len(inspected) == 1
    # Bytes that no longer match their manifest are refused outright.
    video = folder / f"{CLIP_ID}.mp4"
    video.write_bytes(video.read_bytes() + b"x")
    segment["receipt"] = json.loads(out)["receipt"]
    assert _run(monkeypatch, capsys, *dirs, request=segment) == (4, "")
    # New bytes behind a valid manifest get a different receipt and cut ID.
    _manifest(folder)
    assert _run(monkeypatch, capsys, *dirs, request=segment) == (6, "")


def test_late_reads_seek_to_the_exact_verified_frame(tmp_path: Path) -> None:
    library = Library(tmp_path)
    _package(library.exports, late=0.25)
    cut = library.describe()
    # A receipt without an exact audio clock must decode from the beginning.
    slow = {**cut, "receipt": {**cut["receipt"], "seekable": False}}
    for start, end in ((144, 216), (281, 288)):
        outputs = [tmp_path / name for name in ("seek.mp4", "scan.mp4")]
        for path, basis in zip(outputs, (cut, slow), strict=True):
            path.write_bytes(library.media_read(basis, "library_segment", start, end))
        assert _decoded(outputs[0], "v") == _decoded(outputs[1], "v")
        assert len(_decoded(outputs[0], "a")) == len(_decoded(outputs[1], "a"))
    for frame in (0, 143, 287):
        assert library.media_read(
            cut, "library_frame", frame, frame + 1
        ) == library.media_read(slow, "library_frame", frame, frame + 1)


def test_terminating_a_real_segment_encode_leaves_nothing_behind(
    tmp_path: Path,
) -> None:
    library = Library(tmp_path)
    _package(library.exports, frames=72, audio=3.003, size="1920x1080")
    cut = library.describe()
    staging = tmp_path / "staging"
    staging.mkdir()
    process = subprocess.Popen(
        library.argv(),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        env=library.env(TMPDIR=str(staging)),
    )
    assert process.stdin and process.stdout
    fields = {"binding": cut["binding"], "receipt": cut.get("receipt")}
    process.stdin.write(
        library.line("library_segment", startFrame=0, endFrame=72, **fields)
    )
    process.stdin.close()
    deadline = time.monotonic() + 30
    while not list(staging.glob("*/preview.mp4")):
        assert time.monotonic() < deadline and process.poll() is None
        time.sleep(0.005)
    process.send_signal(signal.SIGTERM)
    assert process.stdout.read() == b""
    assert process.wait(timeout=10) == 4
    assert list(staging.iterdir()) == []
    listing = subprocess.run(
        ["ps", "-A", "-o", "args="], check=True, stdout=subprocess.PIPE, text=True
    ).stdout
    assert str(staging) not in listing
