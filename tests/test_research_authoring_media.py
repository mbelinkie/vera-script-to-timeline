"""The usage-count clock read must stay inside the exact pinned, project-local cut."""

from __future__ import annotations

import hashlib
import io
import json
import sys
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import pytest
import vera_timeline_agent.research_cut_binding as binder
from vera_timeline_agent import research_authoring_media as worker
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
    "pin": SNAPSHOT,
    "rowId": "00000000-0000-4000-8000-000000000021",
    "payloadId": "00000000-0000-4000-8000-000000000022",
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


def _cut(folder: Path, *, clock: bool) -> str:
    """Write a package whose video bytes carry the clock commitment when requested."""
    folder.mkdir(parents=True)
    video = f"{CLIP_ID}.mp4"
    srt = f"{CLIP_ID}.en.srt"
    body = b"synthetic inspected fixture" + (_trailer(CLOCK) if clock else b"")
    (folder / video).write_bytes(body)
    (folder / srt).write_bytes(b"1\n00:00:00,500 --> 00:00:00,900\nCaption\n")
    digest = hashlib.sha256(body).hexdigest()
    record: Json = {
        **cut_identity(SNAPSHOT),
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
    (folder / f"{CLIP_ID}.json").write_text(json.dumps(record))
    return digest


def _media(digest: str) -> SimpleNamespace:
    return SimpleNamespace(
        content_hash="sha256:" + digest,
        probe_hash="sha256:" + "b" * 64,
        video_frames=[None] * 8,
        video={},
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
) -> tuple[int, str]:
    monkeypatch.setattr(sys, "argv", ["worker", str(root), *map(str, extra)])
    line = json.dumps(REQUEST).encode() + b"\n"
    monkeypatch.setattr(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(line)))
    code = worker.main()
    return code, capsys.readouterr().out


def test_reads_only_the_exact_version_copy_and_returns_binding_with_verified_clock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    digest = _cut(root / "Research Clips" / CLIP_ID / "3" / "placeholder", clock=True)
    (root / "Research Clips" / CLIP_ID / "3" / "placeholder").rename(
        root / "Research Clips" / CLIP_ID / "3" / digest
    )
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    before = _tree(root)
    code, out = _run(monkeypatch, capsys, root)
    assert code == 0
    result = json.loads(out)
    assert set(result) == {"binding", "transcriptClock"}
    assert result["binding"]["clipVersion"] == 3
    assert result["binding"]["loggedStartFrame"] == 0
    assert result["binding"]["loggedEndFrame"] == 8
    assert result["transcriptClock"]["firstFrame"] == CLOCK["firstFrame"]
    assert result["transcriptClock"]["frameDuration"] == CLOCK["frameDuration"]
    # Nothing is copied, exported, prepared or rewritten.
    assert _tree(root) == before


def test_a_cut_without_committed_clock_evidence_returns_no_clock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _cut(parent / "placeholder", clock=False)
    (parent / "placeholder").rename(parent / digest)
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
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    before = _tree(tmp_path)
    code, out = _run(monkeypatch, capsys, root, exports)
    assert (code, out) == (3, "")
    assert _tree(tmp_path) == before
    assert not (root / "Research Clips").exists()


def test_a_copy_for_a_different_selection_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _cut(parent / "placeholder", clock=True)
    (parent / "placeholder").rename(parent / digest)
    manifest = parent / digest / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["exportStartMs"] = 400
    manifest.write_text(json.dumps(record))
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: _media(digest))
    code, out = _run(monkeypatch, capsys, root)
    assert (code, out) == (4, "")
