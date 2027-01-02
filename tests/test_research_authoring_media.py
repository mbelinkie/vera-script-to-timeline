"""The usage-count clock read must stay inside the exact pinned, project-local cut."""

from __future__ import annotations

import hashlib
import io
import json
import shutil
import signal
import subprocess
import sys
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import pytest
import vera_timeline_agent.research_cut_binding as binder
from vera_timeline_agent import research_authoring_media as worker
from vera_timeline_agent.media_preparation import MediaPreparationError, MediaTools
from vera_timeline_agent.research_cut_binding import Json, cut_identity

CLIP_ID = "d3e55d4a-72a9-4900-92a0-033d184a7cc8"
SNAPSHOT: Json = {
    "clipId": CLIP_ID,
    "clipVersion": 3,
    "researchProjectId": "project",
    "catalogVideoId": "catalog",
    "video": {"youtubeVideoId": "abcdefghijk"},
    "loggedSelection": {
        "trackId": "track",
        "transcriptVersion": 1,
        "exportStartMs": 500,
        "exportEndMs": 4500,
    },
}
REQUEST = {
    "action": "read_cut_clock",
    "clipId": CLIP_ID,
    "clipVersion": SNAPSHOT["clipVersion"],
    "researchProjectId": SNAPSHOT["researchProjectId"],
}
CLOCK: Json = {
    "schemaVersion": 1,
    "transcriptVersionId": "00000000-0000-4000-8000-000000000031",
    "trackId": "track",
    "trackVersion": 1,
    "trackContentSha256": "a" * 64,
    "alignmentFingerprint": "b" * 64,
    "alignmentAudioSha256": "sha256:" + "c" * 64,
    "firstFrame": {"numerator": 12004, "denominator": 24000},
    "frameDuration": {"numerator": 1001, "denominator": 24000},
    "frameCount": 8,
}


def _trailer(clock: Json) -> bytes:
    evidence = {key: value for key, value in clock.items() if key != "mediaSha256"}
    canonical = json.dumps(evidence, sort_keys=True, separators=(",", ":")).encode()
    return (
        (56).to_bytes(4, "big")
        + b"uuid"
        + bytes.fromhex("8a4266a98b524776bd451c894db33d53")
        + hashlib.sha256(canonical).digest()
    )


def _cut(folder: Path, *, clock: bool, offset: Json | None = None) -> str:
    """Write a package whose video bytes carry the clock commitment when requested."""
    folder.mkdir(parents=True)
    video = f"{CLIP_ID}.mp4"
    srt = f"{CLIP_ID}.en.srt"
    offset_box = b""
    if offset is not None:
        assert clock
        claims = {
            "audioStartOffset": offset,
            "clipId": CLIP_ID,
            "clipVersion": SNAPSHOT["clipVersion"],
            "exportStartMs": SNAPSHOT["loggedSelection"]["exportStartMs"],
            "exportEndMs": SNAPSHOT["loggedSelection"]["exportEndMs"],
            "projectId": SNAPSHOT["researchProjectId"],
            "transcriptClockSha256": _trailer(CLOCK)[-32:].hex(),
        }
        offset_box = bytes.fromhex("0000003875756964c30e9fa558be458a9873487a4c1824c6")
        offset_box += hashlib.sha256(
            json.dumps(claims, sort_keys=True, separators=(",", ":")).encode()
        ).digest()
    body = (
        b"synthetic inspected fixture"
        + offset_box
        + (_trailer(CLOCK) if clock else b"")
    )
    (folder / video).write_bytes(body)
    (folder / srt).write_bytes(b"1\n00:00:00,500 --> 00:00:00,900\nCaption\n")
    digest = hashlib.sha256(body).hexdigest()
    record: Json = {
        **cut_identity(SNAPSHOT),
        "clipVersion": SNAPSHOT["clipVersion"],
        "artifacts": [
            {
                "name": path.name,
                "byteSize": path.stat().st_size,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
            for path in (folder / video, folder / srt)
        ],
    }
    if clock:
        record["transcriptVersionId"] = CLOCK["transcriptVersionId"]
        record["transcriptClock"] = {**CLOCK, "mediaSha256": digest}
    if offset is not None:
        record["audioStartOffset"] = offset
    (folder / f"{CLIP_ID}.json").write_text(json.dumps(record))
    return digest


def _synthetic_stream_inventory(
    tools: MediaTools, args: list[str], *, timeout: float = 600
) -> bytes:
    """Stand in for FFprobe only when the media inspector is also synthetic."""
    tools.check_cancel()
    assert args == [
        tools.ffprobe,
        "-v",
        "error",
        "-show_entries",
        "stream=index,codec_type",
        "-of",
        "json",
        args[-1],
    ]
    assert Path(args[-1]).name != "cut.mp4"  # Never qualify a private decode copy.
    return (
        b'{"streams":[{"index":0,"codec_type":"video"},'
        b'{"index":1,"codec_type":"audio"}]}'
    )


def _media(digest: str) -> SimpleNamespace:
    return SimpleNamespace(
        content_hash="sha256:" + digest,
        probe_hash="sha256:" + "b" * 64,
        video_frames=[None] * 8,
        video={"width": 640, "height": 480},
        audio={"index": 1, "sample_rate": 48000},
        audio_origin=Fraction(0),
        audio_hash="sha256:" + "c" * 64,
        rate=Fraction(24000, 1001),
        pts_origin=Fraction(0),
        time_base=Fraction(1001, 24000),
    )


def _tree(root: Path) -> dict[str, bytes | None]:
    return {
        str(path.relative_to(root)): path.read_bytes() if path.is_file() else None
        for path in sorted(root.rglob("*"))
    }


def _run(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    root: Path,
    *extra: Path,
    request: Json = REQUEST,
) -> tuple[int, str]:
    monkeypatch.setattr(sys, "argv", ["worker", str(root), *map(str, extra)])
    line = json.dumps(request).encode() + b"\n"
    monkeypatch.setattr(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(line)))
    previous = signal.getsignal(signal.SIGTERM)
    assert previous is not None
    try:
        code = worker.main()
    finally:
        signal.signal(signal.SIGTERM, previous)
    return code, capsys.readouterr().out


def test_timed_cut_does_not_reuse_an_older_or_unversioned_export(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    media, exports = tmp_path / "media", tmp_path / "exports"
    old = exports / CLIP_ID
    digest = _cut(old, clock=False)
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    pin = {**SNAPSHOT, "clipVersion": 4}
    request = {
        "pin": pin,
        "rowId": CLIP_ID,
        "payloadId": CLIP_ID,
        "action": "resolve",
        "materialize": True,
        "requireRevision": True,
    }
    manifest = old / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    assert _run(monkeypatch, capsys, media, exports, request=request) == (3, "")
    record.pop("clipVersion")
    manifest.write_text(json.dumps(record))
    assert _run(monkeypatch, capsys, media, exports, request=request) == (3, "")
    assert not media.exists()
    before = _tree(old)

    exact = exports / f"{CLIP_ID}-v4"
    shutil.copytree(old, exact)
    (exact / manifest.name).write_text(json.dumps({**record, "clipVersion": 4}))
    code, output = _run(monkeypatch, capsys, media, exports, request=request)
    assert code == 0
    assert json.loads(output)["binding"]["clipVersion"] == 4
    assert (media / "Research Clips" / CLIP_ID / "4" / digest / manifest.name).is_file()
    assert _tree(old) == before


def test_reads_only_the_exact_version_copy_and_returns_binding_with_verified_clock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    digest = _cut(root / "Research Clips" / CLIP_ID / "3" / "placeholder", clock=True)
    (root / "Research Clips" / CLIP_ID / "3" / "placeholder").rename(
        root / "Research Clips" / CLIP_ID / "3" / digest
    )
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    before = _tree(root)
    code, out = _run(monkeypatch, capsys, root)
    assert code == 0
    result = json.loads(out)
    assert set(result) == {"pin", "binding", "transcriptClock", "audioStartOffset"}
    assert result["pin"] == SNAPSHOT
    assert result["audioStartOffset"] is None
    assert result["binding"]["clipVersion"] == 3
    assert result["binding"]["loggedStartFrame"] == 0
    assert result["binding"]["loggedEndFrame"] == 8
    assert result["transcriptClock"]["firstFrame"] == CLOCK["firstFrame"]
    assert result["transcriptClock"]["frameDuration"] == CLOCK["frameDuration"]
    # Nothing is copied, exported, prepared or rewritten.
    assert _tree(root) == before


@pytest.mark.parametrize("case", ["positive", "negative", "missing", "tampered"])
def test_describe_returns_only_committed_offset_without_changing_plain_resolve(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    case: str,
) -> None:
    root = tmp_path / "media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    offset = (
        None
        if case == "missing"
        else {"numerator": -1 if case == "negative" else 1, "denominator": 5}
    )
    digest = _cut(parent / "placeholder", clock=True, offset=offset)
    cut = parent / digest
    (parent / "placeholder").rename(cut)
    if case == "tampered":
        manifest = cut / f"{CLIP_ID}.json"
        record = json.loads(manifest.read_text())
        record["audioStartOffset"] = {"numerator": 2, "denominator": 5}
        manifest.write_text(json.dumps(record))
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    before = _tree(root)
    request = {
        "action": "resolve",
        "pin": SNAPSHOT,
        "rowId": CLIP_ID,
        "payloadId": CLIP_ID,
        "materialize": False,
    }
    code, out = _run(monkeypatch, capsys, root, request=request)
    assert code == 0
    plain = json.loads(out)
    assert set(plain) == {"binding", "descriptor", "sourceFrameMap"}
    code, out = _run(
        monkeypatch, capsys, root, request={**request, "includeTranscriptClock": True}
    )
    assert code == 0
    result = json.loads(out)
    assert result.pop("transcriptClock") == {**CLOCK, "mediaSha256": digest}
    assert result.pop("audioStartOffset") == (
        offset if case in {"positive", "negative"} else None
    )
    assert result == plain
    code, out = _run(
        monkeypatch, capsys, root, request={**request, "includeDisplaySize": True}
    )
    assert code == 0
    assert json.loads(out) == {**plain, "displaySize": {"width": 640, "height": 480}}
    assert _tree(root) == before


def test_a_cut_without_committed_clock_evidence_returns_no_clock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _cut(parent / "placeholder", clock=False)
    (parent / "placeholder").rename(parent / digest)
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    code, out = _run(monkeypatch, capsys, root)
    assert code == 0
    assert json.loads(out)["transcriptClock"] is None


def test_a_latest_only_export_cut_is_never_used_for_another_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    root.mkdir()
    exports = tmp_path / "exports"
    digest = _cut(exports / CLIP_ID, clock=True)
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    before = _tree(tmp_path)
    code, out = _run(monkeypatch, capsys, root, exports)
    assert (code, out) == (3, "")
    assert _tree(tmp_path) == before
    assert not (root / "Research Clips").exists()


def test_a_copy_for_a_different_project_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _cut(parent / "placeholder", clock=True)
    (parent / "placeholder").rename(parent / digest)
    manifest = parent / digest / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["projectId"] = "different-project"
    manifest.write_text(json.dumps(record))
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    code, out = _run(monkeypatch, capsys, root)
    assert (code, out) == (4, "")


def _real_cut(
    folder: Path,
    *,
    manifest_clock: Json | None,
    committed_clock: Json | None,
    audio: bool = True,
) -> str:
    """A disposable real 8-frame 24000/1001 MP4 with the clock committed at its end."""
    folder.mkdir(parents=True)
    video = folder / f"{CLIP_ID}.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-nostdin",
            "-f", "lavfi", "-i", "testsrc=size=64x64:rate=24000/1001",
            *(("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono") if audio else ()),
            "-frames:v", "8", "-shortest",
            "-vf", "scale=out_color_matrix=bt709,setsar=1",
            "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
            "-color_range", "tv", "-g", "1",
            *(("-c:a", "aac") if audio else ("-an",)), "-movflags", "+faststart",
            str(video),
        ],
        check=True,
    )  # fmt: skip
    if committed_clock is not None:
        with video.open("ab") as stream:
            stream.write(_trailer(committed_clock))
    (folder / f"{CLIP_ID}.en.srt").write_bytes(
        b"1\n00:00:00,500 --> 00:00:00,900\nCaption\n"
    )
    digest = hashlib.sha256(video.read_bytes()).hexdigest()
    record: Json = {
        **cut_identity(SNAPSHOT),
        "clipVersion": SNAPSHOT["clipVersion"],
        "artifacts": [
            {
                "name": path.name,
                "byteSize": path.stat().st_size,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
            for path in (video, folder / f"{CLIP_ID}.en.srt")
        ],
    }
    if manifest_clock is not None:
        record["transcriptVersionId"] = manifest_clock["transcriptVersionId"]
        record["transcriptClock"] = {**manifest_clock, "mediaSha256": digest}
    (folder / f"{CLIP_ID}.json").write_text(json.dumps(record))
    return digest


def _read_real(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    *,
    manifest_clock: Json | None,
    committed_clock: Json | None,
) -> Json:
    root = tmp_path / "media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _real_cut(
        parent / "placeholder",
        manifest_clock=manifest_clock,
        committed_clock=committed_clock,
    )
    (parent / "placeholder").rename(parent / digest)
    before = _tree(root)
    code, out = _run(monkeypatch, capsys, root)
    assert code == 0
    assert _tree(root) == before
    result: Json = json.loads(out)
    return result


@pytest.mark.parametrize(
    "streams",
    [
        [],
        [{"index": 1, "codec_type": "video"}],
        [{"index": 0, "codec_type": "video"}, {"index": 2, "codec_type": "audio"}],
        [{"index": 0, "codec_type": "video"}, {"index": True, "codec_type": "audio"}],
        [
            {"index": 0, "codec_type": "video"},
            {"index": 1, "codec_type": "audio"},
            {"index": 2, "codec_type": "audio"},
        ],
    ],
)
def test_invalid_stream_inventory_refuses_before_media_inspection(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    streams: list[Json],
) -> None:
    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    folder = exports / f"{CLIP_ID}-v3"
    _cut(folder, clock=False)
    before = _tree(tmp_path)

    def inventory(tools: MediaTools, args: list[str], *, timeout: float = 600) -> bytes:
        _synthetic_stream_inventory(tools, args, timeout=timeout)
        assert Path(args[-1]) == folder / f"{CLIP_ID}.mp4"
        return json.dumps({"streams": streams}).encode()

    def unexpected(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Invalid inventory reached media inspection")

    monkeypatch.setattr(MediaTools, "run", inventory)
    monkeypatch.setattr(binder, "inspect_media", unexpected)
    assert _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={
            "action": "resolve",
            "pin": SNAPSHOT,
            "rowId": CLIP_ID,
            "payloadId": CLIP_ID,
            "materialize": False,
        },
    ) == (4, "")
    assert _tree(tmp_path) == before


@pytest.mark.parametrize("audio", [True, False])
def test_real_verified_cut_inventory_preserves_sound_or_verified_absence(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    audio: bool,
) -> None:
    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    _real_cut(
        exports / f"{CLIP_ID}-v3",
        manifest_clock=None,
        committed_clock=None,
        audio=audio,
    )
    before = _tree(tmp_path)
    code, out = _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={
            "action": "resolve",
            "pin": SNAPSHOT,
            "rowId": CLIP_ID,
            "payloadId": CLIP_ID,
            "materialize": False,
        },
    )
    assert code == 0
    result = json.loads(out)
    assert result["binding"]["loggedEndFrame"] == 8
    mappings = result["sourceFrameMap"]["sourceAudioStreamMappings"]
    assert len(mappings) == int(audio)
    assert _tree(tmp_path) == before


def test_a_real_cut_with_a_committed_clock_and_decoded_cadence_returns_the_clock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    result = _read_real(
        tmp_path, monkeypatch, capsys, manifest_clock=CLOCK, committed_clock=CLOCK
    )
    assert result["binding"]["loggedEndFrame"] == 8
    assert result["transcriptClock"]["firstFrame"] == CLOCK["firstFrame"]
    assert result["transcriptClock"]["frameCount"] == 8


def test_a_clock_whose_commitment_is_not_in_the_decoded_media_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    forged = {**CLOCK, "firstFrame": {"numerator": 6, "denominator": 24000}}
    # The manifest claims a different origin than the one committed in the MP4.
    result = _read_real(
        tmp_path, monkeypatch, capsys, manifest_clock=forged, committed_clock=CLOCK
    )
    assert result["transcriptClock"] is None


def test_a_clock_without_any_commitment_in_the_media_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    result = _read_real(
        tmp_path, monkeypatch, capsys, manifest_clock=CLOCK, committed_clock=None
    )
    assert result["transcriptClock"] is None


def test_a_clock_that_disagrees_with_the_decoded_cadence_or_frame_count_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    for index, wrong in enumerate(
        [
            {**CLOCK, "frameDuration": {"numerator": 1, "denominator": 25}},
            {**CLOCK, "frameCount": 9},
        ]
    ):
        result = _read_real(
            tmp_path / str(index),
            monkeypatch,
            capsys,
            manifest_clock=wrong,
            committed_clock=wrong,
        )
        assert result["transcriptClock"] is None


@pytest.mark.parametrize("location", ["cache", "revisioned", "legacy"])
def test_frame_reads_verified_cut_without_materializing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    location: str,
) -> None:
    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    exports.mkdir()
    parent = root / "Research Clips" / CLIP_ID / "3"
    cut = (
        parent / "placeholder"
        if location == "cache"
        else exports / (f"{CLIP_ID}-v3" if location == "revisioned" else CLIP_ID)
    )
    digest = _cut(cut, clock=False)
    if location == "cache":
        cut.rename(parent / digest)
        cut = parent / digest
    if location == "legacy":
        manifest = cut / f"{CLIP_ID}.json"
        record = json.loads(manifest.read_text())
        del record["clipVersion"]
        manifest.write_text(json.dumps(record))
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    before = _tree(tmp_path)
    common = {"pin": SNAPSHOT, "rowId": CLIP_ID, "payloadId": CLIP_ID}
    code, out = _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={**common, "action": "resolve", "materialize": False},
    )
    assert code == 0
    binding = json.loads(out)["binding"]
    frame = {
        **common,
        "action": "frame",
        "binding": binding,
        "startFrame": 0,
        "endFrame": 1,
        "materialize": True,
    }
    decoded: list[Path] = []

    def extract(args: list[str], **kwargs: object) -> None:
        assert kwargs == {"check": True, "timeout": 90}
        assert args[0] == "ffmpeg"
        assert args[args.index("-vf") + 1] == r"select=eq(n\,0)"
        staged = Path(args[args.index("-i") + 1])
        assert staged != cut / f"{CLIP_ID}.mp4"
        assert staged.read_bytes() == (cut / f"{CLIP_ID}.mp4").read_bytes()
        decoded.append(staged)

    monkeypatch.setattr(subprocess, "run", extract)
    assert _run(monkeypatch, capsys, root, exports, request=frame) == (0, "")
    assert len(decoded) == 1 and not decoded[0].exists()
    wrong = {**frame, "binding": {**binding, "clipVersion": 2}}
    assert _run(monkeypatch, capsys, root, exports, request=wrong) == (4, "")
    assert _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={**frame, "startFrame": 8, "endFrame": 9},
    ) == (4, "")
    if location != "cache":
        assert _run(
            monkeypatch,
            capsys,
            root,
            exports,
            request={**frame, "action": "preview"},
        ) == (3, "")
        assert _run(monkeypatch, capsys, root, exports) == (3, "")
    assert len(decoded) == 1
    assert _tree(tmp_path) == before


def test_frame_refuses_a_changed_private_copy(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    exports.mkdir()
    digest = _cut(exports / f"{CLIP_ID}-v3", clock=False)
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    common = {"pin": SNAPSHOT, "rowId": CLIP_ID, "payloadId": CLIP_ID}
    code, out = _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={**common, "action": "resolve", "materialize": False},
    )
    assert code == 0
    before = _tree(tmp_path)

    def changed_copy(_source: Path, destination: Path) -> Path:
        destination.write_bytes(b"changed private copy")
        return destination

    def unexpected(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Unverified private copy reached FFmpeg")

    monkeypatch.setattr(shutil, "copyfile", changed_copy)
    monkeypatch.setattr(subprocess, "run", unexpected)
    assert _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={
            **common,
            "action": "frame",
            "binding": json.loads(out)["binding"],
            "startFrame": 0,
            "endFrame": 1,
        },
    ) == (4, "")
    assert _tree(tmp_path) == before


@pytest.mark.parametrize(
    "defect", ["missing", "version", "unversioned", "identity", "hash"]
)
def test_frame_refuses_unverified_export_without_fallback_or_writes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    defect: str,
) -> None:
    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    exports.mkdir()
    cut = exports / f"{CLIP_ID}-v3"
    digest = _cut(cut, clock=False)
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    common = {"pin": SNAPSHOT, "rowId": CLIP_ID, "payloadId": CLIP_ID}
    code, out = _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={**common, "action": "resolve", "materialize": False},
    )
    assert code == 0
    frame = {
        **common,
        "action": "frame",
        "binding": json.loads(out)["binding"],
        "startFrame": 0,
        "endFrame": 1,
    }
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    if defect == "missing":
        cut.rename(exports / f"{CLIP_ID}-v2")
    elif defect == "hash":
        (cut / f"{CLIP_ID}.mp4").write_bytes(b"corrupted")
    else:
        if defect == "version":
            record["clipVersion"] = 2
        elif defect == "unversioned":
            del record["clipVersion"]
        else:
            record["projectId"] = "other"
        manifest.write_text(json.dumps(record))
    if defect != "missing":
        # An invalid revisioned package must not silently select another package.
        _cut(exports / CLIP_ID, clock=False)
    before = _tree(tmp_path)

    def unexpected(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Unverified media reached FFmpeg")

    monkeypatch.setattr(subprocess, "run", unexpected)
    monkeypatch.setattr(MediaTools, "run", unexpected)
    assert _run(monkeypatch, capsys, root, exports, request=frame) == (
        3 if defect == "missing" else 4,
        "",
    )
    assert _tree(tmp_path) == before


@pytest.mark.parametrize(
    "rate,sample_rate,first,last",
    [
        (Fraction(24000, 1001), 48000, 2002, 6006),
        (Fraction(30000, 1001), 44100, 1472, 4415),
        (Fraction(25), 48000, 1920, 5760),
    ],
)
def test_preview_absolute_sample_bounds(
    rate: Fraction, sample_rate: int, first: int, last: int
) -> None:
    assert worker.preview_audio_bounds(1, 3, rate, sample_rate) == (first, last)
    left = worker.preview_audio_bounds(1, 2, rate, sample_rate)
    right = worker.preview_audio_bounds(2, 3, rate, sample_rate)
    assert left[1] == right[0]
    assert left[0] == first and right[1] == last


@pytest.mark.parametrize("offset", [Fraction(1, 10), Fraction(-1, 10)])
def test_long_library_segment_is_exact_and_bounded(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    offset: Fraction,
) -> None:
    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    digest = _cut(exports / f"{CLIP_ID}-v3", clock=False)
    media = _media(digest)
    media.video_frames = [None] * 14400
    media.audio_origin = offset
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: media)
    common = {"pin": SNAPSHOT, "rowId": CLIP_ID, "payloadId": CLIP_ID}
    code, out = _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={**common, "action": "resolve", "materialize": False},
    )
    assert code == 0
    binding = json.loads(out)["binding"]
    request = {
        **common,
        "action": "library_segment",
        "binding": binding,
        "startFrame": 7,
        "endFrame": 79,
    }
    before = _tree(tmp_path)
    commands: list[list[str]] = []
    counted = b"72\n"

    def encode(_tools: MediaTools, args: list[str], *, timeout: float = 600) -> bytes:
        if args[0] == "ffprobe":
            if "stream=index,codec_type" in args:
                assert Path(args[-1]) == exports / f"{CLIP_ID}-v3" / f"{CLIP_ID}.mp4"
                return _synthetic_stream_inventory(_tools, args, timeout=timeout)
            return counted
        assert timeout == 90
        assert (
            args[args.index("-vf") + 1]
            == "trim=start_frame=7:end_frame=79,setpts=PTS-STARTPTS"
        )
        assert (
            f"({offset.numerator}/{offset.denominator})/TB"
            in args[args.index("-af") + 1]
        )
        assert (
            "atrim=start_sample=14014:end_sample=158158" in args[args.index("-af") + 1]
        )
        staged = Path(args[args.index("-i") + 1])
        assert (
            staged.read_bytes()
            == (exports / f"{CLIP_ID}-v3" / f"{CLIP_ID}.mp4").read_bytes()
        )
        commands.append(args)
        Path(args[-1]).write_bytes(b"fake mp4")
        return b""

    monkeypatch.setattr(MediaTools, "run", encode)
    for bad in (
        {"endFrame": 14400},
        {"endFrame": 80},
        {"startFrame": 79},
        {"startFrame": -1},
        {"endFrame": 14401},
        {"binding": {**binding, "mediaReferenceId": "wrong"}},
    ):
        assert _run(monkeypatch, capsys, root, exports, request={**request, **bad}) == (
            4,
            "",
        )
    assert not commands
    assert _run(monkeypatch, capsys, root, exports, request=request) == (0, "fake mp4")
    assert len(commands) == 1 and not Path(commands[0][-1]).exists()
    assert _tree(tmp_path) == before

    # An encoder that lost or repeated a frame would shift every later one.
    counted = b"71\n"
    assert _run(monkeypatch, capsys, root, exports, request=request) == (4, "")
    counted = b"72\n"
    commands.clear()

    # Oversized worker output must not escape as a truncated successful MP4.
    monkeypatch.setattr(worker, "LIBRARY_SEGMENT_MAX_BYTES", 7)
    assert _run(monkeypatch, capsys, root, exports, request=request) == (4, "")
    assert len(commands) == 1 and not Path(commands[0][-1]).exists()
    assert _tree(tmp_path) == before


@pytest.mark.parametrize("cancelled", [False, True])
def test_library_segment_refuses_changed_or_cancelled_private_copy(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    cancelled: bool,
) -> None:
    import threading

    root, exports = tmp_path / "media", tmp_path / "exports"
    root.mkdir()
    digest = _cut(exports / f"{CLIP_ID}-v3", clock=False)
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    common = {"pin": SNAPSHOT, "rowId": CLIP_ID, "payloadId": CLIP_ID}
    code, out = _run(
        monkeypatch,
        capsys,
        root,
        exports,
        request={**common, "action": "resolve", "materialize": False},
    )
    assert code == 0
    cancel = threading.Event()
    original = shutil.copyfile
    staged: list[Path] = []

    def copy(source: Path, destination: Path) -> Path:
        staged.append(destination)
        if cancelled:
            original(source, destination)
            cancel.set()
        else:
            destination.write_bytes(b"wrong")
        return destination

    def unexpected(
        tools: MediaTools, args: list[str], *, timeout: float = 600
    ) -> bytes:
        if "stream=index,codec_type" in args:
            assert Path(args[-1]) == exports / f"{CLIP_ID}-v3" / f"{CLIP_ID}.mp4"
            return _synthetic_stream_inventory(tools, args, timeout=timeout)
        pytest.fail("Cancelled or unverified private copy reached FFmpeg")

    monkeypatch.setattr(shutil, "copyfile", copy)
    monkeypatch.setattr(MediaTools, "run", unexpected)
    error = MediaPreparationError if cancelled else ValueError
    with pytest.raises(error):
        worker.resolve(
            root,
            exports,
            {
                **common,
                "action": "library_segment",
                "binding": json.loads(out)["binding"],
                "startFrame": 1,
                "endFrame": 3,
            },
            cancel,
        )
    assert len(staged) == 1 and not staged[0].exists()
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(("bounded", "threads"), [(False, "4"), (True, "1")])
def test_preview_encodes_with_the_fast_preset(bounded: bool, threads: str) -> None:
    geometry = binder.CutGeometry(
        content_hash="sha256:" + "a" * 64,
        manifest_hash="sha256:" + "b" * 64,
        frame_count=100,
        rate=Fraction(25),
        audio_origin=None,
        sample_rate=None,
        pts_origin=Fraction(0),
        seekable=False,
    )
    command = worker.preview_command(
        Path("cut.mp4"), Path("out.mp4"), geometry, 0, 50, bounded=bounded
    )
    assert command[command.index("-preset") + 1] == "veryfast"
    assert command[command.index("-threads") + 1] == threads
    assert command[command.index("-fps_mode") + 1] == "passthrough"
    assert command[command.index("-bf") + 1] == "0"
