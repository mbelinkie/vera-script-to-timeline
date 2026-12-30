from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import threading
import wave
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from fractions import Fraction
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.request import build_opener

import pytest
from vera_timeline_agent import prep_media_research as adapter
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.prep_media_research import refuse_plain_research_clips

CLIP_ID = "00000000-0000-4000-8000-000000000011"
PROJECT_ID = "00000000-0000-4000-8000-000000000022"
CATALOG_VIDEO_ID = "00000000-0000-4000-8000-000000000033"
TRACK_ID = "00000000-0000-4000-8000-000000000044"
VIDEO_ID = "dQw4w9WgXcQ"


def _snapshot() -> dict[str, Any]:
    return {
        "clipId": CLIP_ID,
        "researchProjectId": PROJECT_ID,
        "catalogVideoId": CATALOG_VIDEO_ID,
        "clipVersion": 7,
        "video": {"youtubeVideoId": VIDEO_ID},
        "loggedSelection": {
            "trackId": TRACK_ID,
            "transcriptVersion": 4,
            "exportStartMs": 12000,
            "exportEndMs": 15000,
        },
    }


def _catalog_record(snapshot: dict[str, Any]) -> dict[str, Any]:
    selection = snapshot["loggedSelection"]
    return {
        "id": snapshot["clipId"],
        "projectId": snapshot["researchProjectId"],
        "catalogVideoId": snapshot["catalogVideoId"],
        "version": snapshot["clipVersion"],
        "video": {"youtubeVideoId": snapshot["video"]["youtubeVideoId"]},
        "selection": {
            "trackId": selection["trackId"],
            "transcriptVersion": selection["transcriptVersion"],
            "exportStartMs": selection["exportStartMs"],
            "exportEndMs": selection["exportEndMs"],
        },
    }


def _cut_response(root: Path) -> dict[str, Any]:
    folder = root / f"{CLIP_ID}-v7"
    return {
        "clips": [
            {
                "clipId": CLIP_ID,
                "videoId": VIDEO_ID,
                "folder": str(folder),
                "mediaPath": str(folder / f"{CLIP_ID}.mp4"),
                "subtitlePaths": [
                    str(folder / f"{CLIP_ID}.en.srt"),
                ],
                "manifestPath": str(folder / f"{CLIP_ID}.json"),
            }
        ]
    }


@dataclass
class _ServerState:
    catalog_records: list[dict[str, Any]]
    cut_status: int = 200
    cut_body: dict[str, Any] = field(default_factory=dict)
    package_path: Path | None = None
    package_source: Path | None = None
    requests: list[dict[str, Any]] = field(default_factory=list)
    catalog_reads: int = 0
    catalog_status: int = 200
    authorize: Callable[[str | None], bool] | None = None
    cut_refusals: list[tuple[str, str | None]] = field(default_factory=list)


@contextmanager
def _serve(state: _ServerState) -> Iterator[str]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send(
            self, status: int, payload: dict[str, Any], retry_after: str | None = None
        ) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            if retry_after is not None:
                self.send_header("Retry-After", retry_after)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            state.requests.append(
                {
                    "method": "GET",
                    "path": self.path,
                    "authorization": self.headers.get("Authorization"),
                }
            )
            if state.authorize and not state.authorize(
                self.headers.get("Authorization")
            ):
                self._send(403, {})
                return
            expected = f"/api/projects/{PROJECT_ID}/clips/{CLIP_ID}"
            if self.path != expected:
                self._send(404, {"error": {"message": "missing"}})
                return
            index = min(state.catalog_reads, len(state.catalog_records) - 1)
            state.catalog_reads += 1
            self._send(state.catalog_status, state.catalog_records[index])

        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            state.requests.append(
                {
                    "method": "POST",
                    "path": self.path,
                    "authorization": self.headers.get("Authorization"),
                    "body": json.loads(body),
                }
            )
            if state.authorize and not state.authorize(
                self.headers.get("Authorization")
            ):
                self._send(403, {})
                return
            if state.cut_refusals:
                code, retry_after = state.cut_refusals.pop(0)
                self._send(503, {"error": {"code": code}}, retry_after)
                return
            if state.package_path is not None and state.cut_status == 200:
                if state.package_source is not None:
                    shutil.copytree(state.package_source, state.package_path)
                else:
                    state.package_path.mkdir(parents=True, exist_ok=True)
            self._send(state.cut_status, state.cut_body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{int(server.server_address[1])}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def _byte_cut(folder: Path, snapshot: dict[str, Any], *, content: bytes) -> Path:
    """Model the producer's revision-bearing package without invoking FFmpeg."""
    from vera_timeline_agent.research_cut_binding import cut_identity

    folder.mkdir(parents=True)
    artifacts = []
    for name, data in (
        (f"{CLIP_ID}.mp4", content),
        (f"{CLIP_ID}.en.srt", b"fixture subtitle"),
    ):
        (folder / name).write_bytes(data)
        artifacts.append(
            {
                "name": name,
                "byteSize": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
        )
    (folder / f"{CLIP_ID}.json").write_text(
        json.dumps(
            {
                **cut_identity(snapshot),
                "clipVersion": snapshot["clipVersion"],
                "artifacts": artifacts,
            }
        )
    )
    return folder


def _generated_audio_cut(
    folder: Path,
    snapshot: dict[str, Any],
    *,
    audio_seconds: float | None = 3.25,
    tagged_video: bool = True,
    sample_rate: int = 48000,
    committed_clock: bool = True,
    companion_box: bool = False,
) -> Path:
    from vera_timeline_agent.research_cut_binding import cut_identity

    folder.mkdir(parents=True)
    video = folder / f"{CLIP_ID}.mp4"
    args = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=64x64:r=24:d=3.25",
    ]
    if audio_seconds is not None:
        args += [
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:sample_rate={sample_rate}:duration={audio_seconds}",
        ]
    args += [
        "-vf",
        "setsar=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
    ]
    if tagged_video:
        args += [
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-x264-params",
            "colorprim=bt709:transfer=bt709:colormatrix=bt709",
        ]
    if audio_seconds is not None:
        args += ["-c:a", "aac"]
    subprocess.run([*args, str(video)], check=True)
    # Verified original-source clock: the decoded cut starts 125 ms before
    # the saved source range. The binding commits the clock to the cut bytes.
    version_id = "00000000-0000-4000-8000-000000000055"
    clock = {
        "schemaVersion": 1,
        "transcriptVersionId": version_id,
        "trackId": TRACK_ID,
        "trackVersion": snapshot["loggedSelection"]["transcriptVersion"],
        "trackContentSha256": "a" * 64,
        "alignmentFingerprint": "b" * 64,
        "alignmentAudioSha256": "sha256:" + "c" * 64,
        "firstFrame": {"numerator": 95, "denominator": 8},
        "frameDuration": {"numerator": 1, "denominator": 24},
        "frameCount": 78,
    }
    canonical = json.dumps(clock, sort_keys=True, separators=(",", ":")).encode()
    if committed_clock:
        with video.open("ab") as stream:
            if companion_box:
                # Synthetic preceding offset box; this ticket does not validate it.
                stream.write(
                    (56).to_bytes(4, "big")
                    + b"uuid"
                    + bytes.fromhex("c30e9fa558be458a9873487a4c1824c6")
                    + bytes(32)
                )
            stream.write(
                (56).to_bytes(4, "big")
                + b"uuid"
                + bytes.fromhex("8a4266a98b524776bd451c894db33d53")
                + hashlib.sha256(canonical).digest()
            )
    clock["mediaSha256"] = hashlib.sha256(video.read_bytes()).hexdigest()
    srt = folder / f"{CLIP_ID}.en.srt"
    srt.write_text("1\n00:00:00,000 --> 00:00:01,000\nGenerated caption\n")
    (folder / f"{CLIP_ID}.json").write_text(
        json.dumps(
            {
                **cut_identity(snapshot),
                "clipVersion": snapshot["clipVersion"],
                "transcriptVersionId": version_id,
                **({"transcriptClock": clock} if committed_clock else {}),
                "artifacts": [
                    {
                        "name": path.name,
                        "byteSize": path.stat().st_size,
                        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    }
                    for path in (video, srt)
                ],
            }
        )
    )
    return folder


@pytest.mark.slow
@pytest.mark.parametrize("tagged_video", [True, False], ids=["tagged", "untagged"])
def test_authorized_logged_cut_audio_exact_nonzero_source_window(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tagged_video: bool
) -> None:
    snapshot = _snapshot()
    generated = _generated_audio_cut(
        tmp_path / "generated",
        snapshot,
        tagged_video=tagged_video,
        companion_box=not tagged_video,
    )
    root = tmp_path / "exports"
    root.mkdir()
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=_cut_response(root),
        package_path=root / f"{CLIP_ID}-v7",
        package_source=generated,
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "synthetic-test-bearer")
    with _serve(state) as origin:
        cut = adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )
    assert isinstance(cut, Path)
    assert state.catalog_reads == 2
    wav = tmp_path / "selection.wav"
    evidence = adapter.prepare_logged_clip_audio(snapshot, cut, wav)
    assert evidence["snapshot"] == snapshot
    assert evidence["firstSample"] == 6000
    assert evidence["endSample"] == 150000
    assert evidence["durationSamples"] == 144000
    reference = tmp_path / "decoded.wav"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(cut / f"{CLIP_ID}.mp4"),
            "-map",
            "0:1",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-c:a",
            "pcm_s16le",
            str(reference),
        ],
        check=True,
    )
    with wave.open(str(wav), "rb") as actual, wave.open(str(reference), "rb") as raw:
        assert (
            actual.getnchannels(),
            actual.getframerate(),
            actual.getsampwidth(),
            actual.getnframes(),
        ) == (1, 48000, 2, 144000)
        raw.setpos(6000)
        assert actual.readframes(144000) == raw.readframes(144000)
    assert (
        evidence["contentHash"]
        == "sha256:" + hashlib.sha256(wav.read_bytes()).hexdigest()
    )
    (cut / f"{CLIP_ID}.mp4").write_bytes(b"wrong hash")
    with pytest.raises(ValueError, match="byte verification"):
        adapter.prepare_logged_clip_audio(snapshot, cut, tmp_path / "bad.wav")
    assert not (tmp_path / "bad.wav").exists()


@pytest.mark.slow
@pytest.mark.parametrize("companion_box", [False, True])
def test_logged_cut_refuses_missing_committed_clock(
    tmp_path: Path, companion_box: bool
) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated", snapshot, companion_box=companion_box
    )
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    del record["transcriptClock"]
    manifest.write_text(json.dumps(record))
    original = {path.name: path.read_bytes() for path in cut.iterdir()}
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError, match="manifest has no transcriptClock"
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()
    assert {path.name: path.read_bytes() for path in cut.iterdir()} == original


@pytest.mark.slow
def test_logged_cut_legacy_clock_maps_zero_offset(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, committed_clock=False)
    original = {path.name: path.read_bytes() for path in cut.iterdir()}
    output = tmp_path / "selection.wav"
    evidence = adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert evidence["firstSample"] == 0
    assert evidence["endSample"] == 144000
    assert evidence["durationSamples"] == 144000
    reference = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(cut / f"{CLIP_ID}.mp4"),
            "-map",
            "0:1",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-f",
            "s16le",
            "-",
        ]
    )
    with wave.open(str(output), "rb") as wav:
        assert wav.getnframes() == 144000
        assert wav.readframes(144000) == reference[: 144000 * 2]
    assert {path.name: path.read_bytes() for path in cut.iterdir()} == original


@pytest.mark.slow
@pytest.mark.parametrize("audio_seconds", [3.12, 3.125], ids=["short", "boundary"])
def test_logged_cut_audio_timestamp_tail(tmp_path: Path, audio_seconds: float) -> None:
    from vera_timeline_agent.logged_clip_audio import inspect_logged_cut_audio
    from vera_timeline_agent.media_preparation import MediaTools

    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated", snapshot, audio_seconds=audio_seconds
    )
    media = inspect_logged_cut_audio(cut / f"{CLIP_ID}.mp4", tools=MediaTools())
    assert media.audio is not None
    assert media.audio_origin == 0
    stream = media.audio
    base = Fraction(stream["time_base"])
    stream_end = (int(stream["start_pts"]) + int(stream["duration_ts"])) * base
    requested_end = Fraction(25, 8)
    assert Fraction(media.audio_samples, int(stream["sample_rate"])) >= requested_end
    output = tmp_path / "selection.wav"
    if audio_seconds == 3.12:
        assert 0 < requested_end - stream_end < Fraction(1024, 48000)
        with pytest.raises(
            adapter.ResearchCutError, match="does not cover the exact saved window"
        ):
            adapter.prepare_logged_clip_audio(snapshot, cut, output)
        assert not output.exists()
    else:
        assert stream_end == requested_end
        evidence = adapter.prepare_logged_clip_audio(snapshot, cut, output)
        assert evidence["firstSample"] == 6000
        assert evidence["endSample"] == 150000
        assert evidence["durationSamples"] == 144000
        with wave.open(str(output), "rb") as wav:
            assert wav.getnframes() == 144000


@pytest.mark.slow
@pytest.mark.parametrize("tagged_video", [True, False], ids=["tagged", "untagged"])
@pytest.mark.parametrize(
    ("audio_seconds", "message"),
    [(None, "audio is unavailable"), (2.0, "does not cover")],
)
def test_logged_cut_refuses_missing_or_short_audio(
    tmp_path: Path, audio_seconds: float | None, message: str, tagged_video: bool
) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated",
        snapshot,
        audio_seconds=audio_seconds,
        tagged_video=tagged_video,
    )
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match=message) as error:
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    if audio_seconds is None:
        from vera_timeline_agent.media_preparation import MediaPreparationError

        cause = error.value.__cause__
        assert isinstance(cause, MediaPreparationError)
        assert cause.code == "ambiguous_streams"
    assert not output.exists()


@pytest.mark.slow
@pytest.mark.parametrize("tagged_video", [True, False], ids=["tagged", "untagged"])
def test_visual_binding_still_requires_tagged_logged_cut(
    tmp_path: Path, tagged_video: bool
) -> None:
    from vera_timeline_agent.media_preparation import MediaPreparationError, MediaTools
    from vera_timeline_agent.research_cut_binding import bind_research_cut

    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated", snapshot, tagged_video=tagged_video
    )
    row: dict[str, Any] = {
        "id": "00000000-0000-4000-8000-000000000021",
        "researchClip": snapshot,
        "payload": {"payloadId": "00000000-0000-4000-8000-000000000022"},
        "visualOnlyTiming": {"kind": "visual_only"},
    }
    if tagged_video:
        _, media, descriptor = bind_research_cut(row, cut, MediaTools())
        assert media.video["color_space"] == "bt709"
        assert descriptor["logicalSourceBounds"]["endFrame"] == 78
    else:
        with pytest.raises(
            MediaPreparationError, match="decoded SDR metadata missing or changes"
        ) as error:
            bind_research_cut(row, cut, MediaTools())
        assert error.value.code == "unsupported_profile"
        assert "frameBinding" not in row


@pytest.mark.slow
@pytest.mark.parametrize("tagged_video", [True, False], ids=["tagged", "untagged"])
def test_logged_cut_refuses_unsupported_audio_sample_rate(
    tmp_path: Path, tagged_video: bool
) -> None:
    from vera_timeline_agent.media_preparation import MediaPreparationError

    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated", snapshot, tagged_video=tagged_video, sample_rate=32000
    )
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="audio is unavailable") as error:
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    cause = error.value.__cause__
    assert isinstance(cause, MediaPreparationError)
    assert cause.code == "unsupported_profile"
    assert "selected AAC/PCM mono/stereo 44.1/48k required" in str(cause)
    assert not output.exists()


@pytest.mark.slow
@pytest.mark.parametrize("invalid_clock", ["mismatched", "null"])
def test_untagged_logged_cut_refuses_uncommitted_source_clock(
    tmp_path: Path, invalid_clock: str
) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, tagged_video=False)
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    # Keep the MP4 and its verified digest intact, but change its source origin.
    if invalid_clock == "null":
        record["transcriptClock"] = None
    else:
        record["transcriptClock"]["firstFrame"] = {"numerator": 12, "denominator": 1}
    manifest.write_text(json.dumps(record))
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError, match="source clock could not be verified"
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
@pytest.mark.parametrize(
    ("stream_index", "code", "message"),
    [
        (0, "unsupported_vfr_or_timebase", "decoded PTS/duration is not CFR"),
        (1, "unsupported_audio_offset", "decoded audio discontinuity/drift"),
    ],
)
def test_untagged_logged_cut_refuses_discontinuous_timing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stream_index: int,
    code: str,
    message: str,
) -> None:
    from vera_timeline_agent.media_preparation import MediaPreparationError, MediaTools

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, tagged_video=False)
    original_run = MediaTools.run

    def discontinuous_probe(
        self: MediaTools, command: list[str], *, timeout: float = 600
    ) -> bytes:
        result = original_run(self, command, timeout=timeout)
        if "-show_frames" not in command:
            return result
        probe = json.loads(result)
        frames = [
            frame for frame in probe["frames"] if frame["stream_index"] == stream_index
        ]
        # Two ticks exceed the video cadence or one-tick audio bound,
        # while remaining below the separate 1 ms audio drift limit.
        frames[3]["pts"] += 2
        return json.dumps(probe).encode()

    monkeypatch.setattr(MediaTools, "run", discontinuous_probe)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="audio is unavailable") as error:
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    cause = error.value.__cause__
    assert isinstance(cause, MediaPreparationError)
    assert cause.code == code
    assert message in str(cause)
    assert not output.exists()


@pytest.mark.parametrize("legacy_version", [6, None])
def test_old_revision_with_identical_selection_is_not_reused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, legacy_version: int | None
) -> None:
    snapshot = _snapshot()
    old = {**snapshot, "clipVersion": 6}
    root = tmp_path / "exports"
    old_folder = _byte_cut(root / CLIP_ID, old, content=b"old media")
    old_manifest = old_folder / f"{CLIP_ID}.json"
    if legacy_version is None:
        record = json.loads(old_manifest.read_text())
        del record["clipVersion"]
        old_manifest.write_text(json.dumps(record))
    original_manifest = old_manifest.read_bytes()
    new_source = _byte_cut(tmp_path / "generated", snapshot, content=b"new media")
    target = root / f"{CLIP_ID}-v{snapshot['clipVersion']}"
    response = _cut_response(root)
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=response,
        package_path=target,
        package_source=new_source,
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")
    with _serve(state) as origin:
        result = adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )

    assert result == target
    assert [r["method"] for r in state.requests] == ["GET", "POST", "GET"]
    assert state.requests[1]["body"]["expectedClipVersion"] == snapshot["clipVersion"]
    assert (target / f"{CLIP_ID}.mp4").read_bytes() == b"new media"
    assert (old_folder / f"{CLIP_ID}.mp4").read_bytes() == b"old media"
    assert old_manifest.read_bytes() == original_manifest


@pytest.mark.parametrize("layout", [CLIP_ID, f"{CLIP_ID}-v7"])
def test_exact_revision_cache_hit_requires_current_authorization(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, layout: str
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    package = _byte_cut(root / layout, snapshot, content=b"current")
    state = _ServerState([_catalog_record(snapshot)])
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with _serve(state) as origin:
        result = adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )

    assert result == package
    assert [r["method"] for r in state.requests] == ["GET"]
    assert state.requests[0]["authorization"] == "Bearer fake-test-token"


@pytest.mark.parametrize("status", [401, 403])
def test_cached_cut_denied_by_catalog(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    _byte_cut(root / f"{CLIP_ID}-v7", snapshot, content=b"current")
    state = _ServerState([_catalog_record(snapshot)], catalog_status=status)
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")
    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutAuthorizationError, match="authorization"),
    ):
        adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )
    assert [r["method"] for r in state.requests] == ["GET"]


def test_cached_cut_without_bearer_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    _byte_cut(root / CLIP_ID, snapshot, content=b"current")
    monkeypatch.delenv("VERA_RESEARCH_BEARER", raising=False)
    state = _ServerState([_catalog_record(snapshot)])
    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutError, match="BEARER"),
    ):
        adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )
    assert state.requests == []


@pytest.mark.parametrize("revision", [None, 6, True, 7.0, "7"])
@pytest.mark.parametrize("cached", [True, False])
def test_revision_specific_package_refuses_bad_revision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, revision: Any, cached: bool
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    target = root / f"{CLIP_ID}-v7"
    package = _byte_cut(
        target if cached else tmp_path / "source", snapshot, content=b"media"
    )
    manifest = package / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    if revision is None:
        del record["clipVersion"]
    else:
        record["clipVersion"] = revision
    manifest.write_text(json.dumps(record))
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=_cut_response(root),
        package_path=target,
        package_source=None if cached else package,
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")
    with (
        _serve(state) as origin,
        pytest.raises(ValueError, match="frozen clip revision"),
    ):
        adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )
    assert [r["method"] for r in state.requests] == (
        ["GET"] if cached else ["GET", "POST", "GET"]
    )
    assert (target / f"{CLIP_ID}.json").read_bytes() == manifest.read_bytes()


def test_audio_private_copy_requires_producer_revision(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _byte_cut(tmp_path / "old", {**snapshot, "clipVersion": 6}, content=b"old")
    output = tmp_path / "audio.wav"
    with pytest.raises(ValueError, match="frozen clip revision"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.parametrize("bearer", [None, "person-test-token"])
def test_cut_uses_one_authenticated_clip_and_checks_catalog_before_and_after(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bearer: str | None
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=_cut_response(root),
        package_path=root / f"{CLIP_ID}-v7",
        package_source=_byte_cut(tmp_path / "source", snapshot, content=b"new media"),
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with _serve(state) as origin:
        result = adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin, bearer=bearer
        )

    assert result == root / f"{CLIP_ID}-v7"
    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]
    assert [request["path"] for request in state.requests] == [
        f"/api/projects/{PROJECT_ID}/clips/{CLIP_ID}",
        f"/api/projects/{PROJECT_ID}/clips/cut",
        f"/api/projects/{PROJECT_ID}/clips/{CLIP_ID}",
    ]
    assert all(
        request["authorization"] == f"Bearer {bearer or 'fake-test-token'}"
        for request in state.requests
    )
    assert state.requests[1]["body"] == {
        "clipIds": [CLIP_ID],
        "authorizationConfirmed": True,
        "expectedClipVersion": 7,
    }


def test_only_known_yt_dlp_failure_returns_typed_failure_after_catalog_recheck(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    message = (
        f"Media provider exited with code 1: ERROR: [youtube] {VIDEO_ID}: "
        "Video unavailable."
    )
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_status=422,
        cut_body={
            "error": {
                "code": "clip_cut_failed",
                "message": message,
                "retryable": False,
            }
        },
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with _serve(state) as origin:
        result = adapter.acquire_research_cut(
            snapshot,
            tmp_path / "research",
            research_origin=origin,
            catalog_origin=origin,
        )

    assert result == adapter.ResearchAcquisitionFailure(CLIP_ID, message)
    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]


def test_catalog_must_match_frozen_clip_version_before_post(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    changed = _catalog_record(snapshot)
    changed["version"] += 1
    _byte_cut(tmp_path / "research" / f"{CLIP_ID}-v7", snapshot, content=b"cached")
    state = _ServerState([changed], cut_body=_cut_response(tmp_path / "research"))
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutError, match="no longer matches"),
    ):
        adapter.acquire_research_cut(
            snapshot,
            tmp_path / "research",
            research_origin=origin,
            catalog_origin=origin,
        )

    assert [request["method"] for request in state.requests] == ["GET"]


def test_catalog_must_still_match_after_cut_before_returning_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    changed = _catalog_record(snapshot)
    changed["version"] += 1
    root = tmp_path / "research"
    state = _ServerState(
        [_catalog_record(snapshot), changed],
        cut_body=_cut_response(root),
        package_path=root / f"{CLIP_ID}-v7",
        package_source=_byte_cut(tmp_path / "source", snapshot, content=b"new media"),
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutError, match="no longer matches"),
    ):
        adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )

    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]


def test_auth_and_renderer_failures_are_not_downgraded_to_download_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_status=422,
        cut_body={
            "error": {
                "code": "clip_cut_failed",
                "message": "Logged clip range is beyond the available source video.",
                "retryable": False,
            }
        },
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutError, match="HTTP 422"),
    ):
        adapter.acquire_research_cut(
            snapshot,
            tmp_path / "research",
            research_origin=origin,
            catalog_origin=origin,
        )

    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]


def test_authorization_failure_is_not_downgraded_to_download_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_status=401,
        cut_body={"error": {"code": "authentication_required", "message": "no"}},
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutError, match="authorization was refused"),
    ):
        adapter.acquire_research_cut(
            snapshot,
            tmp_path / "research",
            research_origin=origin,
            catalog_origin=origin,
        )

    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]


def test_cut_path_must_match_the_trusted_clip_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    body = _cut_response(root)
    body["clips"][0]["folder"] = str(tmp_path / "outside")
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=body,
        package_path=root / f"{CLIP_ID}-v7",
    )
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with (
        _serve(state) as origin,
        pytest.raises(adapter.ResearchCutError, match="path or identity"),
    ):
        adapter.acquire_research_cut(
            snapshot, root, research_origin=origin, catalog_origin=origin
        )


def test_timeout_is_a_transport_error_not_a_typed_download_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class _Response:
        status = 200

        def __init__(self, value: dict[str, Any]) -> None:
            self._body = json.dumps(value).encode("utf-8")

        def __enter__(self) -> _Response:
            return self

        def __exit__(self, *_args: Any) -> None:
            return None

        def read(self, _length: int) -> bytes:
            return self._body

    class _TimeoutOnCut:
        calls = 0

        def open(self, request: Any, timeout: int) -> _Response:
            self.calls += 1
            if request.get_method() == "GET":
                return _Response(_catalog_record(_snapshot()))
            raise TimeoutError

    opener = _TimeoutOnCut()
    monkeypatch.setattr(adapter, "build_opener", lambda *_args: opener)
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "fake-test-token")

    with pytest.raises(adapter.ResearchCutError, match="service request failed"):
        adapter.acquire_research_cut(
            _snapshot(),
            tmp_path / "research",
            research_origin=adapter.DEFAULT_RESEARCH_ORIGIN,
            catalog_origin=adapter.DEFAULT_CATALOG_ORIGIN,
        )

    assert opener.calls == 2


@pytest.mark.parametrize(
    ("code", "headers", "expected_waits", "error"),
    [
        ("clip_cuts_busy", ["30", "20"], [30, 20], None),
        ("clip_cuts_busy", ["30", "30"], [30, 30], None),
        ("clip_cuts_busy", ["30", "20", "30"], [30, 20], "Research is busy"),
        ("clip_cuts_busy", ["30", "30", "30"], [30, 30], "Research is busy"),
        ("clip_cuts_busy", [None], [30], None),
        ("clip_cuts_busy", ["not a delay"], [30], None),
        ("clip_cuts_busy", ["9" * 5000], [], "Research is busy"),
        ("clip_cut_stopped", ["30"], [], r"failed \(HTTP 503\)"),
    ],
)
def test_cut_busy_waits_only_within_budget(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    code: str,
    headers: list[str | None],
    expected_waits: list[int],
    error: str | None,
) -> None:
    snapshot = _snapshot()
    root = tmp_path / "research"
    package = root / f"{CLIP_ID}-v7"
    source = _byte_cut(tmp_path / "source", snapshot, content=b"fixture clip")
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=_cut_response(root),
        package_path=package,
        package_source=source,
        cut_refusals=[(code, header) for header in headers],
    )
    waits: list[float] = []
    monkeypatch.setattr(
        adapter, "monotonic", lambda: sum(waits) + len(state.requests) / 10
    )
    monkeypatch.setattr(adapter, "sleep", waits.append)

    with _serve(state) as origin:

        def acquire() -> Path | adapter.ResearchAcquisitionFailure:
            return adapter.acquire_research_cut(
                snapshot,
                root,
                research_origin=origin,
                catalog_origin=origin,
                bearer=lambda: f"fake-token-{len(state.requests)}",
            )

        if error is None:
            assert acquire() == package
        else:
            with pytest.raises(adapter.ResearchCutError, match=error):
                acquire()
            assert not package.exists()

    assert waits == expected_waits
    attempts = len(expected_waits) + 1
    assert [request["method"] for request in state.requests] == [
        "GET",
        *["POST", "GET"] * attempts,
    ]
    assert [request["authorization"] for request in state.requests] == [
        f"Bearer fake-token-{index}" for index in range(len(state.requests))
    ]


def test_slow_catalog_rechecks_count_against_cut_retry_deadline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_refusals=[("clip_cuts_busy", "30")] * 3,
    )
    now = 0.0
    catalog_seconds = 23
    cut_times: list[float] = []

    def advance(seconds: float) -> None:
        nonlocal now
        now += seconds

    class SlowCatalog:
        def __init__(self, *handlers: Any) -> None:
            self.opener = build_opener(*handlers)

        def open(self, request: Any, timeout: float) -> Any:
            if request.get_method() == "GET":
                advance(min(catalog_seconds, timeout))
                if timeout < catalog_seconds:
                    raise TimeoutError
            else:
                assert timeout == adapter.REQUEST_TIMEOUT_SECONDS
                cut_times.append(now)
            return self.opener.open(request, timeout=timeout)

    monkeypatch.setattr(adapter, "build_opener", SlowCatalog)
    monkeypatch.setattr(adapter, "monotonic", lambda: now, raising=False)
    monkeypatch.setattr(adapter, "sleep", advance)
    with _serve(state) as origin, pytest.raises(adapter.ResearchCutBusyError):
        adapter.acquire_research_cut(
            snapshot,
            tmp_path / "research",
            research_origin=origin,
            catalog_origin=origin,
            bearer="fake-token",
        )

    assert cut_times == [23, 76]
    assert now == catalog_seconds + adapter.MAX_CUT_RETRY_WAIT_SECONDS


def test_stop_during_cut_busy_wait_does_not_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = _snapshot()
    state = _ServerState(
        [_catalog_record(snapshot)], cut_refusals=[("clip_cuts_busy", "30")]
    )

    def stop_wait(seconds: float) -> None:
        assert seconds == 30
        raise KeyboardInterrupt

    monkeypatch.setattr(adapter, "sleep", stop_wait)
    with _serve(state) as origin, pytest.raises(KeyboardInterrupt):
        adapter.acquire_research_cut(
            snapshot,
            tmp_path / "research",
            research_origin=origin,
            catalog_origin=origin,
            bearer="fake-token",
        )
    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]


def test_non_loopback_origins_are_refused() -> None:
    with pytest.raises(adapter.ResearchCutError, match="loopback origin"):
        adapter._loopback_origin("http://example.com:43110", "Research origin")


def _plain_clip(**source: Any) -> dict[str, Any]:
    return {
        "form": "library_item",
        "transcriptEvidence": "none",
        "clipId": CLIP_ID,
        "source": source,
        "startMs": 0,
        "endMs": 900,
    }


@pytest.mark.parametrize("place", ["row", "additional", "attached", "slot", "overlay"])
def test_build_refuses_a_clip_without_transcript_evidence(place: str) -> None:
    clip = {"researchClip": _plain_clip(title="Harbor reel", localFile={})}
    empty: dict[str, Any] = {"type": "visual_only"}
    note: dict[str, Any] = {"type": "narration", "state": "active"}
    row = {
        "row": empty | clip,
        "additional": empty | {"additionalVisuals": [clip]},
        "attached": note | {"attachedFootage": {"clip": clip}},
        "slot": note | {"primaryVisualSequence": {"slots": [{"payload": clip}]}},
        "overlay": note | {"overlayEvents": [{"payload": clip}]},
    }[place]
    with pytest.raises(ValueError) as refused:
        refuse_plain_research_clips({"activeDraft": {"blocks": [row]}})
    # The compiler says the same words; see compiler-v2.test.ts.
    assert str(refused.value) == (
        'RESEARCH_MEDIA_UNRESOLVED: The clip "Harbor reel" can\'t be built yet. '
        "Its original is a file on someone's Mac, and builds can't use those files "
        "yet. Move it to the Stash to build the rest of the script."
    )


def test_build_allows_transcript_clips_and_waiting_visuals() -> None:
    waiting = {"payload": {"researchClip": _plain_clip()}}
    refuse_plain_research_clips(
        {
            "activeDraft": {
                "blocks": [
                    {"type": "section"},
                    {"type": "visual_only", "researchClip": _snapshot()},
                    {
                        "type": "narration",
                        "state": "active",
                        "unattachedVisuals": [waiting],
                    },
                ]
            }
        }
    )


def test_prepare_refuses_before_any_download_or_narration(tmp_path: Path) -> None:
    row = {"type": "visual_only", "researchClip": _plain_clip()}
    document = {
        "id": "a",
        "projectId": "b",
        "liveContentHash": "c",
        "liveHeadSequence": 0,
        "activeDraft": {"blocks": [row]},
    }
    script = tmp_path / "script.json"
    script.write_text(json.dumps(document))
    (tmp_path / "compiler-dependencies.json").write_text(
        json.dumps(
            {
                "schemaVersion": "compiler-dependencies/v2",
                "compiler": {"version": "compiler/v2"},
                "document": {
                    "documentId": "a",
                    "projectId": "b",
                    "contentHash": "c",
                    "liveHeadSequence": 0,
                },
            }
        )
    )
    project = tmp_path / "project"
    project.mkdir()

    def never(*_: Any, **__: Any) -> None:
        pytest.fail("Nothing may be fetched or spoken for a refused build")

    with pytest.raises(ValueError, match="placed without a transcript"):
        prepare_project(script, tmp_path, project, acquire=never, narration=never)
    assert list(project.iterdir()) == []
