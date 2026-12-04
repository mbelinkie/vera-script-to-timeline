from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import threading
import wave
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent import prep_media_research as adapter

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


@contextmanager
def _serve(state: _ServerState) -> Iterator[str]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send(self, status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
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
    offset_box_first: bool = False,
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
    with video.open("ab") as stream:
        if offset_box_first:
            stream.write(
                (56).to_bytes(4, "big")
                + b"uuid"
                + bytes.fromhex("c30e9fa558be458a9873487a4c1824c6")
                + bytes(32)
            )
        if committed_clock:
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
                "transcriptClock": clock,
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
        tmp_path / "generated", snapshot, tagged_video=tagged_video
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
def test_untagged_logged_cut_refuses_uncommitted_source_clock(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, tagged_video=False)
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    # Keep the MP4 and its verified digest intact, but change its source origin.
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


def test_cut_uses_one_authenticated_clip_and_checks_catalog_before_and_after(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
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
            snapshot, root, research_origin=origin, catalog_origin=origin
        )

    assert result == root / f"{CLIP_ID}-v7"
    assert [request["method"] for request in state.requests] == ["GET", "POST", "GET"]
    assert [request["path"] for request in state.requests] == [
        f"/api/projects/{PROJECT_ID}/clips/{CLIP_ID}",
        f"/api/projects/{PROJECT_ID}/clips/cut",
        f"/api/projects/{PROJECT_ID}/clips/{CLIP_ID}",
    ]
    assert all(
        request["authorization"] == "Bearer fake-test-token"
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


def test_non_loopback_origins_are_refused() -> None:
    with pytest.raises(adapter.ResearchCutError, match="loopback origin"):
        adapter._loopback_origin("http://example.com:43110", "Research origin")


@pytest.mark.slow
def test_logged_cut_refuses_timestamp_shortfall_despite_aac_padding(
    tmp_path: Path,
) -> None:
    from fractions import Fraction

    from vera_timeline_agent.media_preparation import (
        MediaTools,
        inspect_logged_cut_audio,
    )

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, audio_seconds=3.12)
    media = inspect_logged_cut_audio(cut / f"{CLIP_ID}.mp4", tools=MediaTools())
    assert media.audio is not None and media.audio_origin is not None
    rate = int(media.audio["sample_rate"])
    base = Fraction(media.audio["time_base"])
    stream_end = (
        int(media.audio["start_pts"]) + int(media.audio["duration_ts"])
    ) * base
    # Saved window ends 3 s after a 125 ms committed lead-in.
    wanted_end = Fraction(25, 8)
    timestamped = stream_end - media.audio_origin
    # Timestamps fall short of the saved end by less than one AAC packet while
    # the decoded count (which includes padding) alone would cover it.
    assert 0 < wanted_end - timestamped < Fraction(1024, rate)
    assert Fraction(media.audio_samples, rate) >= wanted_end
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


def _drop_manifest_clock(cut: Path) -> None:
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    del record["transcriptClock"]
    manifest.write_text(json.dumps(record))


@pytest.mark.slow
def test_logged_cut_refuses_missing_committed_clock(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    _drop_manifest_clock(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError, match="manifest has no transcriptClock"
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_orphan_offset_box_without_clock(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated",
        snapshot,
        committed_clock=False,
        offset_box_first=True,
    )
    _drop_manifest_clock(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError, match="manifest has no transcriptClock"
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_manifest_clock_without_commitment(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, committed_clock=False)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_genuine_legacy_cut_keeps_clip_relative_mapping(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, committed_clock=False)
    _drop_manifest_clock(cut)
    before = (cut / f"{CLIP_ID}.mp4").read_bytes()
    result = adapter.prepare_logged_clip_audio(
        snapshot, cut, tmp_path / "selection.wav"
    )
    assert (result["firstSample"], result["endSample"]) == (0, 144000)
    assert (cut / f"{CLIP_ID}.mp4").read_bytes() == before


@pytest.mark.slow
def test_committed_clock_with_offset_box_first_uses_nonzero_origin(
    tmp_path: Path,
) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, offset_box_first=True)
    result = adapter.prepare_logged_clip_audio(
        snapshot, cut, tmp_path / "selection.wav"
    )
    assert (result["firstSample"], result["endSample"]) == (6000, 150000)


@pytest.mark.slow
def test_logged_cut_refuses_clock_digest_mismatch(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["firstFrame"] = {"numerator": 12, "denominator": 1}
    manifest.write_text(json.dumps(record))
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_clock_media_hash_mismatch(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["mediaSha256"] = "0" * 64
    manifest.write_text(json.dumps(record))
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_accepts_window_ending_exactly_at_audio_timestamp_end(
    tmp_path: Path,
) -> None:
    from fractions import Fraction

    from vera_timeline_agent.media_preparation import (
        MediaTools,
        inspect_logged_cut_audio,
        logged_audio_timestamp_end,
    )

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, audio_seconds=3.125)
    media = inspect_logged_cut_audio(cut / f"{CLIP_ID}.mp4", tools=MediaTools())
    assert media.audio is not None and media.audio_origin is not None
    end = logged_audio_timestamp_end(media.audio, media.audio_frames)
    # Saved window ends exactly where the timestamped audio ends.
    assert end - media.audio_origin == Fraction(25, 8)
    output = tmp_path / "selection.wav"
    result = adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert (result["firstSample"], result["endSample"]) == (6000, 150000)
    with wave.open(str(output), "rb") as stream:
        assert stream.getnframes() == 144000


def _add_empty_audio_edit(video: Path, *, leading: bool, milliseconds: int) -> None:
    """Add an empty edit before/after the audio track's media edit (fixture)."""
    import struct

    data = bytearray(video.read_bytes())

    def kids(start: int, end: int) -> list[tuple[bytes, int, int]]:
        out = []
        i = start
        while i < end:
            size, kind = struct.unpack(">I4s", data[i : i + 8])
            out.append((kind, i, i + size))
            i += size
        return out

    moov = next(k for k in kids(0, len(data)) if k[0] == b"moov")
    trak = [k for k in kids(moov[1] + 8, moov[2]) if k[0] == b"trak"][1]
    edts = next(k for k in kids(trak[1] + 8, trak[2]) if k[0] == b"edts")
    elst = next(k for k in kids(edts[1] + 8, edts[2]) if k[0] == b"elst")
    assert data[elst[1] + 8] == 0
    count = struct.unpack(">I", data[elst[1] + 12 : elst[1] + 16])[0]
    mvhd = next(k for k in kids(moov[1] + 8, moov[2]) if k[0] == b"mvhd")
    timescale = struct.unpack(">I", data[mvhd[1] + 20 : mvhd[1] + 24])[0]
    empty = struct.pack(">iiI", timescale * milliseconds // 1000, -1, 0x10000)
    at = elst[1] + 16 if leading else elst[2]
    data[at:at] = empty
    for box in (elst, edts, trak, moov):
        start = box[1]
        data[start : start + 4] = struct.pack(
            ">I", struct.unpack(">I", data[start : start + 4])[0] + len(empty)
        )
    data[elst[1] + 12 : elst[1] + 16] = struct.pack(">I", count + 1)
    video.write_bytes(data)


def _recommit_media(cut: Path) -> None:
    """Refresh artifact hashes after intentionally changing the MP4 bytes."""
    video = cut / f"{CLIP_ID}.mp4"
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    for artifact in record["artifacts"]:
        if artifact["name"] == video.name:
            artifact["byteSize"] = video.stat().st_size
            artifact["sha256"] = hashlib.sha256(video.read_bytes()).hexdigest()
    manifest.write_text(json.dumps(record))


def _legacy_cut(tmp_path: Path, audio_seconds: float) -> tuple[dict[str, Any], Path]:
    snapshot = _snapshot()
    cut = _generated_audio_cut(
        tmp_path / "generated",
        snapshot,
        audio_seconds=audio_seconds,
        committed_clock=False,
    )
    _drop_manifest_clock(cut)
    return snapshot, cut


@pytest.mark.slow
def test_logged_cut_window_before_trailing_empty_edit_is_accepted(
    tmp_path: Path,
) -> None:
    from fractions import Fraction

    from vera_timeline_agent.media_preparation import (
        MediaTools,
        audio_track_playable_end,
        inspect_logged_cut_audio,
        logged_audio_timestamp_end,
    )

    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    video = cut / f"{CLIP_ID}.mp4"
    _add_empty_audio_edit(video, leading=False, milliseconds=5)
    _recommit_media(cut)
    media = inspect_logged_cut_audio(video, tools=MediaTools())
    assert media.audio is not None
    # Timestamps run through the trailing silence; playable audio ends before it.
    assert audio_track_playable_end(video, 1) == Fraction(16, 5)
    assert logged_audio_timestamp_end(media.audio, media.audio_frames) > Fraction(16, 5)
    result = adapter.prepare_logged_clip_audio(snapshot, cut, tmp_path / "out.wav")
    assert (result["firstSample"], result["endSample"]) == (0, 144000)


@pytest.mark.slow
@pytest.mark.parametrize(("playable_ms", "accepted"), [(2999, False), (3000, True)])
def test_logged_cut_playable_end_caps_coverage_exactly(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    playable_ms: int,
    accepted: bool,
) -> None:
    from fractions import Fraction

    from vera_timeline_agent import media_preparation

    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    monkeypatch.setattr(
        media_preparation,
        "audio_track_playable_end",
        lambda _path, _index: Fraction(playable_ms, 1000),
    )
    output = tmp_path / "selection.wav"
    if accepted:
        result = adapter.prepare_logged_clip_audio(snapshot, cut, output)
        assert result["endSample"] == 144000
    else:
        with pytest.raises(adapter.ResearchCutError, match="does not cover"):
            adapter.prepare_logged_clip_audio(snapshot, cut, output)
        assert not output.exists()


@pytest.mark.slow
def test_logged_cut_leading_empty_edit_shifts_origin_not_end(tmp_path: Path) -> None:
    # 10 ms of leading silence moves the audio origin to 0.01 s, so 2.995 s of
    # audio presents until 3.005 s: a 3.0 s window needs file time 3.01 s.
    # Decoded padding alone would cover the request.
    from vera_timeline_agent.media_preparation import (
        MediaTools,
        inspect_logged_cut_audio,
    )

    snapshot, cut = _legacy_cut(tmp_path, 2.995)
    video = cut / f"{CLIP_ID}.mp4"
    _add_empty_audio_edit(video, leading=True, milliseconds=10)
    _recommit_media(cut)
    media = inspect_logged_cut_audio(video, tools=MediaTools())
    assert media.audio_origin is not None and media.audio_origin > 0
    rate = int(media.audio["sample_rate"]) if media.audio else 0
    assert media.audio_samples / rate >= 3.0
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_playable_end_is_best_effort_for_unsupported_edit_lists(tmp_path: Path) -> None:
    import struct

    from vera_timeline_agent.media_preparation import audio_track_playable_end

    _, cut = _legacy_cut(tmp_path, 3.2)
    video = cut / f"{CLIP_ID}.mp4"
    assert audio_track_playable_end(video, 1) is not None
    data = bytearray(video.read_bytes())
    first = data.index(b"elst")
    second = data.index(b"elst", first + 4)
    count_at = second + 4 + 4
    declared = struct.unpack(">I", data[count_at : count_at + 4])[0]
    # A truncated list and a non-unit rate add no cap; they never refuse a cut.
    data[count_at : count_at + 4] = struct.pack(">I", declared + 1)
    video.write_bytes(data)
    assert audio_track_playable_end(video, 1) is None
    data[count_at : count_at + 4] = struct.pack(">I", declared)
    rate_at = count_at + 4 + 8
    data[rate_at : rate_at + 4] = b"\x00\x02\x00\x00"
    video.write_bytes(data)
    assert audio_track_playable_end(video, 1) is None
    # A video track (index 0) is never read as audio.
    assert audio_track_playable_end(video, 0) is None


@pytest.mark.slow
def test_playable_end_uses_probed_track_and_tolerates_fragments(
    tmp_path: Path,
) -> None:
    from fractions import Fraction

    from vera_timeline_agent.media_preparation import audio_track_playable_end

    def mux(name: str, flags: list[str], second_audio: bool) -> Path:
        out = tmp_path / name
        args = [
            "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
            "color=c=blue:s=64x64:r=24:d=3.25", "-f", "lavfi", "-i",
            "sine=frequency=440:sample_rate=48000:duration=3.2",
        ]  # fmt: skip
        if second_audio:
            args += ["-f", "lavfi", "-i", "sine=sample_rate=48000:duration=1.0"]
        args += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"]
        for index in range(1, 3 if second_audio else 2):
            args += ["-map", "0:v"] if index == 1 else []
            args += ["-map", f"{index}:a"]
        subprocess.run([*args, *flags, str(out)], check=True)
        return out

    two = mux("two.mp4", [], True)
    # The second audio track (index 2) is shorter; index 1 stays the 3.2 s one.
    assert audio_track_playable_end(two, 1) == Fraction(16, 5)
    ended = audio_track_playable_end(two, 2)
    assert ended is None or ended < Fraction(16, 5)
    fragmented = mux("frag.mp4", ["-movflags", "+delay_moov+frag_keyframe"], False)
    # Zero-duration initialization edits must not become a zero cap.
    assert audio_track_playable_end(fragmented, 1) != Fraction(0)


@pytest.mark.slow
def test_logged_cut_timestamp_bound_alone_refuses_padded_shortfall(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Without the edit-list cap, the timestamped end alone must still refuse
    # while decoded padding covers the window.
    from vera_timeline_agent import media_preparation

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, audio_seconds=3.12)
    monkeypatch.setattr(
        media_preparation, "audio_track_playable_end", lambda _path, _index: None
    )
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_missing_clock_when_commitment_is_followed_by_a_box(
    tmp_path: Path,
) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    with video.open("ab") as stream:
        stream.write((8 + 24).to_bytes(4, "big") + b"free" + bytes(24))
    _drop_manifest_clock(cut)
    _recommit_media(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError, match="manifest has no transcriptClock"
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_verifier_refuses_identity_change_after_box_walk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent import research_cut_binding as binding

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    real = binding._top_level_boxes
    calls = {"n": 0}

    def touching(stream: Any, end: int) -> Any:
        calls["n"] += 1
        yield from real(stream, end)
        if calls["n"] == 2:  # first walk is detection; second is the verifier
            os.utime(stream.fileno(), ns=(1, 1))

    monkeypatch.setattr(binding, "_top_level_boxes", touching)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert calls["n"] == 2
    assert not output.exists()


@pytest.mark.slow
def test_valid_clock_followed_by_free_box_is_accepted(tmp_path: Path) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    with video.open("ab") as stream:
        stream.write((8 + 24).to_bytes(4, "big") + b"free" + bytes(24))
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["mediaSha256"] = hashlib.sha256(
        video.read_bytes()
    ).hexdigest()
    manifest.write_text(json.dumps(record))
    _recommit_media(cut)
    result = adapter.prepare_logged_clip_audio(snapshot, cut, tmp_path / "out.wav")
    assert (result["firstSample"], result["endSample"]) == (6000, 150000)


@pytest.mark.slow
def test_logged_cut_refuses_missing_clock_for_extended_size_commitment(
    tmp_path: Path,
) -> None:
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    data = video.read_bytes()
    payload = data[-48:]
    video.write_bytes(
        data[:-56]
        + (1).to_bytes(4, "big")
        + b"uuid"
        + (64).to_bytes(8, "big")
        + payload
    )
    _drop_manifest_clock(cut)
    _recommit_media(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError, match="manifest has no transcriptClock"
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_when_commitment_scan_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent import research_cut_binding as binding

    snapshot, cut = _legacy_cut(tmp_path, 3.2)

    def broken(_video: Path) -> bool:
        raise OSError("scan failed")

    monkeypatch.setattr(binding, "cut_commits_transcript_clock", broken)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be inspected"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_timestamp_end_still_binds_when_edit_cap_is_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Timestamp end 3.120 s is short of the 3.125 s window; a later (looser)
    # edit cap of 3.130 s must not replace it.
    from fractions import Fraction

    from vera_timeline_agent import media_preparation

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, audio_seconds=3.12)
    monkeypatch.setattr(
        media_preparation,
        "audio_track_playable_end",
        lambda _path, _index: Fraction(313, 100),
    )
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_verifier_refuses_clock_digest_in_non_uuid_top_level_box(
    tmp_path: Path,
) -> None:
    # A top-level free box carrying the exact clock UUID and digest bytes must
    # not authenticate the manifest clock.
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    data = video.read_bytes()
    video.write_bytes(data[:-52] + b"free" + data[-48:])
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["mediaSha256"] = hashlib.sha256(
        video.read_bytes()
    ).hexdigest()
    manifest.write_text(json.dumps(record))
    _recommit_media(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_legacy_cut_with_short_zero_padding_keeps_clip_relative_mapping(
    tmp_path: Path,
) -> None:
    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    video = cut / f"{CLIP_ID}.mp4"
    with video.open("ab") as stream:
        stream.write(bytes(4))
    _recommit_media(cut)
    result = adapter.prepare_logged_clip_audio(snapshot, cut, tmp_path / "out.wav")
    assert (result["firstSample"], result["endSample"]) == (0, 144000)


@pytest.mark.slow
def test_logged_cut_delayed_audio_origin_counts_toward_coverage_end(
    tmp_path: Path,
) -> None:
    # Committed clock: the lower bound is fine (105 ms of lead-in remains), but
    # 20 ms of leading silence means 3.10 s of audio presents until file time
    # 3.12 s, short of the 3.125 s the window needs. Decoded padding alone
    # would still cover the request.
    from vera_timeline_agent.media_preparation import (
        MediaTools,
        inspect_logged_cut_audio,
    )

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot, audio_seconds=3.10)
    video = cut / f"{CLIP_ID}.mp4"
    data = video.read_bytes()
    tail = data[-56:]
    video.write_bytes(data[:-56])
    _add_empty_audio_edit(video, leading=True, milliseconds=20)
    video.write_bytes(video.read_bytes() + tail)
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["mediaSha256"] = hashlib.sha256(
        video.read_bytes()
    ).hexdigest()
    manifest.write_text(json.dumps(record))
    _recommit_media(cut)
    media = inspect_logged_cut_audio(video, tools=MediaTools())
    assert media.audio is not None and media.audio_origin is not None
    assert media.audio_origin > 0
    assert media.audio_samples / int(media.audio["sample_rate"]) >= 3.105
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_audio_starting_after_window_start(tmp_path: Path) -> None:
    # Ample audio, but a 10 ms leading empty edit puts the first sample after
    # the saved start: only the lower bound can refuse this.
    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    _add_empty_audio_edit(cut / f"{CLIP_ID}.mp4", leading=True, milliseconds=10)
    _recommit_media(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_clock_marker_hidden_inside_free_box(
    tmp_path: Path,
) -> None:
    # Valid digest-bearing bytes exist at EOF, but inside a final free box
    # payload rather than as a top-level uuid box: not a commitment.
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    data = video.read_bytes()
    marker = data[-56:]
    video.write_bytes(data[:-56] + (8 + 56).to_bytes(4, "big") + b"free" + marker)
    # Recompute media binding for the changed bytes, keep the clock evidence.
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["mediaSha256"] = hashlib.sha256(
        video.read_bytes()
    ).hexdigest()
    manifest.write_text(json.dumps(record))
    _recommit_media(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_short_wav_before_publishing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent import music_input

    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    monkeypatch.setattr(music_input, "inspect_music", lambda *_args: 143_999)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="exact saved window"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_when_decoded_samples_fall_short(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import dataclasses

    from vera_timeline_agent import media_preparation

    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    real = media_preparation.inspect_logged_cut_audio

    def short(path: Path, *, tools: Any) -> Any:
        media = real(path, tools=tools)
        return dataclasses.replace(media, audio_samples=100_000)

    monkeypatch.setattr(media_preparation, "inspect_logged_cut_audio", short)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
@pytest.mark.parametrize("zero_length_edit", [False, True])
def test_logged_cut_refuses_window_crossing_real_trailing_empty_edit(
    tmp_path: Path, zero_length_edit: bool
) -> None:
    # 3.008 s of playable AAC (141 whole packets, so FFmpeg decodes it without
    # a split) then 10 ms of trailing empty edit, optionally preceded by a
    # zero-length empty edit. The saved window is 3.010 s: FFmpeg's timestamps
    # and decoded samples both cover it, so only the real edit-list cap on the
    # probed audio track (stream index 1, not video index 0) can refuse it.
    from fractions import Fraction

    from vera_timeline_agent.media_preparation import (
        MediaTools,
        audio_track_playable_end,
        inspect_logged_cut_audio,
        logged_audio_timestamp_end,
    )

    snapshot = _snapshot()
    snapshot["loggedSelection"]["exportEndMs"] = 15010
    cut = _generated_audio_cut(
        tmp_path / "generated", snapshot, audio_seconds=3.008, committed_clock=False
    )
    _drop_manifest_clock(cut)
    video = cut / f"{CLIP_ID}.mp4"
    if zero_length_edit:
        _add_empty_audio_edit(video, leading=False, milliseconds=0)
    _add_empty_audio_edit(video, leading=False, milliseconds=10)
    _recommit_media(cut)
    media = inspect_logged_cut_audio(video, tools=MediaTools())
    assert media.audio is not None and int(media.audio["index"]) == 1
    rate = int(media.audio["sample_rate"])
    wanted = Fraction(301, 100)
    assert logged_audio_timestamp_end(media.audio, media.audio_frames) >= wanted
    assert Fraction(media.audio_samples, rate) >= wanted
    assert audio_track_playable_end(video, 1) == Fraction(376, 125)  # 3.008 s
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="does not cover"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


def _refresh_clock_media_hash(cut: Path) -> None:
    """Re-bind the manifest clock and artifact hashes to edited MP4 bytes."""
    video = cut / f"{CLIP_ID}.mp4"
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["transcriptClock"]["mediaSha256"] = hashlib.sha256(
        video.read_bytes()
    ).hexdigest()
    manifest.write_text(json.dumps(record))
    _recommit_media(cut)


_CLOCK_UUID = bytes.fromhex("8a4266a98b524776bd451c894db33d53")


@pytest.mark.slow
@pytest.mark.parametrize("detector_passes", [False, True])
def test_logged_cut_refuses_malformed_clock_marker_after_valid_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, detector_passes: bool
) -> None:
    # A valid clock box followed by the same producer UUID with a 31-byte
    # digest. The detector refuses it; with the detector bypassed, the
    # verifier must refuse it too rather than authenticate the earlier box.
    from vera_timeline_agent import research_cut_binding as binding

    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    with video.open("ab") as stream:
        stream.write((8 + 16 + 31).to_bytes(4, "big") + b"uuid" + _CLOCK_UUID)
        stream.write(bytes(31))
    _refresh_clock_media_hash(cut)
    if detector_passes:
        monkeypatch.setattr(binding, "cut_commits_transcript_clock", lambda _v: True)
    output = tmp_path / "selection.wav"
    message = "could not be verified" if detector_passes else "could not be inspected"
    with pytest.raises(adapter.ResearchCutError, match=message):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_logged_cut_refuses_second_clock_marker_with_other_digest(
    tmp_path: Path,
) -> None:
    # Every producer clock marker must match the manifest clock, not just one.
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    data = video.read_bytes()
    assert data[-48:-32] == _CLOCK_UUID
    video.write_bytes(data[:-56] + data[-56:-32] + bytes(32) + data[-56:])
    _refresh_clock_media_hash(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
def test_verifier_refuses_clock_digest_under_another_producer_uuid(
    tmp_path: Path,
) -> None:
    # Same box shape and correct digest, but an unrelated uuid usertype.
    snapshot = _snapshot()
    cut = _generated_audio_cut(tmp_path / "generated", snapshot)
    video = cut / f"{CLIP_ID}.mp4"
    data = video.read_bytes()
    assert data[-48:-32] == _CLOCK_UUID
    video.write_bytes(data[:-48] + bytes.fromhex("11" * 16) + data[-32:])
    _refresh_clock_media_hash(cut)
    output = tmp_path / "selection.wav"
    with pytest.raises(adapter.ResearchCutError, match="could not be verified"):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()


@pytest.mark.slow
@pytest.mark.parametrize("unverifiable", ["N/A", None])
def test_logged_cut_refuses_unverifiable_audio_timestamp_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, unverifiable: str | None
) -> None:
    # duration_ts becomes unavailable at the adapter boundary. Decoded
    # samples (with padding) still cover the window, so falling back to
    # decoded length would wrongly accept; the adapter must refuse instead.
    import dataclasses

    from vera_timeline_agent import media_preparation

    snapshot, cut = _legacy_cut(tmp_path, 3.2)
    real = media_preparation.inspect_logged_cut_audio

    def unstamped(path: Path, *, tools: Any) -> Any:
        media = real(path, tools=tools)
        assert media.audio is not None
        audio = dict(media.audio)
        if unverifiable is None:
            del audio["duration_ts"]
        else:
            audio["duration_ts"] = unverifiable
        assert media.audio_samples >= 144000
        return dataclasses.replace(media, audio=audio)

    monkeypatch.setattr(media_preparation, "inspect_logged_cut_audio", unstamped)
    output = tmp_path / "selection.wav"
    with pytest.raises(
        adapter.ResearchCutError,
        match="timestamped audio end could not be verified",
    ):
        adapter.prepare_logged_clip_audio(snapshot, cut, output)
    assert not output.exists()
