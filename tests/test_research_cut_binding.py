from __future__ import annotations

import hashlib
import json
import os
import shlex
import shutil
import signal
import subprocess
import sys
import time
import uuid
from collections.abc import Callable, Iterable
from contextlib import suppress
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest
from test_research_authoring_media import _synthetic_stream_inventory
from vera_timeline_agent.media_preparation import MediaInspection, MediaTools
from vera_timeline_agent.prep_media import failed_fetch_slate
from vera_timeline_agent.research_cut_binding import (
    Json,
    bind_narrated_research_cut,
    bind_research_cut,
    copy_cut,
    cut_commits_transcript_clock,
    cut_identity,
    read_cached_cut_clock,
    research_clip_folder,
    verified_presentation_clock,
    verified_transcript_clock,
    verify_cut,
)

CLIP_ID = "d3e55d4a-72a9-4900-92a0-033d184a7cc8"
SNAPSHOT: Json = {
    "clipId": CLIP_ID,
    "researchProjectId": "project",
    "catalogVideoId": "catalog",
    "video": {"youtubeVideoId": "abcdefghijk"},
    "loggedSelection": {
        "trackId": "track",
        "transcriptVersion": 1,
        "exportStartMs": 117,
        "exportEndMs": 1129,
    },
}


def _cut(path: Path) -> Path:
    path.mkdir()
    artifacts = []
    for name in (f"{CLIP_ID}.mp4", f"{CLIP_ID}.en.srt"):
        data = name.encode()
        (path / name).write_bytes(data)
        artifacts.append(
            {
                "name": name,
                "byteSize": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
        )
    (path / f"{CLIP_ID}.json").write_text(
        json.dumps({**cut_identity(SNAPSHOT), "artifacts": artifacts})
    )
    return path


@pytest.mark.parametrize(
    ("tail", "expected"),
    [
        (b"", False),
        (b"ordinary legacy media" * 5, False),
        (
            (56).to_bytes(4, "big")
            + b"uuid"
            + bytes.fromhex("8a4266a98b524776bd451c894db33d53")
            + bytes(32),
            True,
        ),
        (
            (56).to_bytes(4, "big")
            + b"uuid"
            + bytes.fromhex("c30e9fa558be458a9873487a4c1824c6")
            + bytes(32),
            True,
        ),
        (
            bytes(8) + bytes.fromhex("8a4266a98b524776bd451c894db33d53") + bytes(32),
            True,
        ),
    ],
    ids=["empty", "legacy", "transcript", "offset-only", "invalid-header"],
)
def test_cut_clock_marker_presence(tmp_path: Path, tail: bytes, expected: bool) -> None:
    video = tmp_path / "cut.mp4"
    video.write_bytes(tail)
    assert cut_commits_transcript_clock(video) is expected


def test_cut_clock_marker_read_failure_is_not_absence(tmp_path: Path) -> None:
    video = tmp_path / "cut.mp4"
    with pytest.raises(OSError):
        cut_commits_transcript_clock(video)
    target = tmp_path / "target.mp4"
    target.write_bytes(b"legacy")
    video.symlink_to(target)
    with pytest.raises(OSError):
        cut_commits_transcript_clock(video)


IDENTITY: Json = {
    "clipId": CLIP_ID,
    "clipVersion": 7,
    "researchProjectId": SNAPSHOT["researchProjectId"],
}
OFFSET = {"numerator": -1, "denominator": 5}


def _commit_timing(
    folder: Path,
    *,
    offset: Json | None,
    frame_count: int = 8,
    duration: Fraction = Fraction(1001, 24000),
    wrong_order: bool = False,
) -> Json:
    """Producer-format fixture: hash the clock, then the separate offset claims."""
    manifest = folder / f"{CLIP_ID}.json"
    video = folder / f"{CLIP_ID}.mp4"
    record = cast(Json, json.loads(manifest.read_text()))
    record["clipVersion"] = IDENTITY["clipVersion"]
    clock = {
        "schemaVersion": 1,
        "transcriptVersionId": "00000000-0000-4000-8000-000000000031",
        "trackId": SNAPSHOT["loggedSelection"]["trackId"],
        "trackVersion": 1,
        "trackContentSha256": "a" * 64,
        "alignmentFingerprint": "b" * 64,
        "alignmentAudioSha256": "sha256:" + "c" * 64,
        "firstFrame": {"numerator": 3, "denominator": 5},
        "frameDuration": {
            "numerator": duration.numerator,
            "denominator": duration.denominator,
        },
        "frameCount": frame_count,
    }

    def digest(value: Json) -> bytes:
        return hashlib.sha256(
            json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
        ).digest()

    clock_digest = digest(clock)
    clock_box = bytes.fromhex("00000038757569648a4266a98b524776bd451c894db33d53")
    clock_box += clock_digest
    offset_box = b""
    if offset is not None:
        record["audioStartOffset"] = offset
        claims = {
            "audioStartOffset": offset,
            "clipId": CLIP_ID,
            "clipVersion": record["clipVersion"],
            "exportEndMs": record["exportEndMs"],
            "exportStartMs": record["exportStartMs"],
            "projectId": record["projectId"],
            "transcriptClockSha256": clock_digest.hex(),
        }
        offset_box = bytes.fromhex("0000003875756964c30e9fa558be458a9873487a4c1824c6")
        offset_box += digest(claims)
    with video.open("ab") as stream:
        stream.write(clock_box + offset_box if wrong_order else offset_box + clock_box)
    media_hash = hashlib.sha256(video.read_bytes()).hexdigest()
    record["transcriptVersionId"] = clock["transcriptVersionId"]
    record["transcriptClock"] = {**clock, "mediaSha256": media_hash}
    next(a for a in record["artifacts"] if a["name"] == video.name).update(
        byteSize=video.stat().st_size, sha256=media_hash
    )
    manifest.write_text(json.dumps(record))
    return record


@pytest.mark.parametrize(
    "case",
    [
        "signed",
        "zero",
        "legacy",
        "forged",
        "missing-field",
        "missing-box",
        "wrong-order",
        "bad-rational",
        "wrong-project",
        "wrong-revision",
        "missing-revision",
        "changed-bytes",
        "wrong-folder",
        "ambiguous",
    ],
)
def test_exact_cached_cut_clock_evidence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    import vera_timeline_agent.research_cut_binding as binder

    root = tmp_path / "Media"
    source = _cut(tmp_path / "source")
    offset = (
        None
        if case in {"legacy", "missing-box"}
        else {"numerator": 0, "denominator": 1}
        if case == "zero"
        else OFFSET
    )
    record = _commit_timing(source, offset=offset, wrong_order=case == "wrong-order")
    pin = {**SNAPSHOT, "clipVersion": 7}
    folder = copy_cut(
        source, pin, research_clip_folder(root, pin), require_revision=True
    )
    manifest = folder / f"{CLIP_ID}.json"
    if case == "forged":
        record["audioStartOffset"] = {"numerator": 1, "denominator": 5}
    elif case == "missing-field":
        del record["audioStartOffset"]
    elif case == "missing-box":
        record["audioStartOffset"] = OFFSET
    elif case == "bad-rational":
        record["audioStartOffset"] = {"numerator": True, "denominator": 0}
    elif case == "wrong-project":
        record["projectId"] = "another-project"
    elif case == "wrong-revision":
        record["clipVersion"] = 8
    elif case == "missing-revision":
        del record["clipVersion"]
    manifest.write_text(json.dumps(record))
    if case == "changed-bytes":
        with (folder / f"{CLIP_ID}.mp4").open("ab") as stream:
            stream.write(b"changed")
    if case == "wrong-folder":
        folder.rename(folder.parent / ("0" * 64))
    if case == "ambiguous":
        (folder.parent / ("0" * 64)).mkdir()
    digest = record["transcriptClock"]["mediaSha256"]
    media = SimpleNamespace(
        content_hash="sha256:" + digest,
        video_frames=[None] * 8,
        rate=Fraction(24000, 1001),
    )
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_a, **_k: media)
    if case in {
        "wrong-project",
        "wrong-revision",
        "missing-revision",
        "changed-bytes",
        "wrong-folder",
        "ambiguous",
    }:
        with pytest.raises(ValueError):
            read_cached_cut_clock(root, IDENTITY, MediaTools())
        if case == "missing-revision":
            assert (
                verified_transcript_clock(folder, pin, cast(MediaInspection, media))
                == record["transcriptClock"]
            )
            assert verified_presentation_clock(
                folder, pin, cast(MediaInspection, media)
            ) == (record["transcriptClock"], None)
        return
    result = read_cached_cut_clock(root, IDENTITY, MediaTools())
    assert result["pin"] == pin
    assert result["binding"] == {
        "clipId": CLIP_ID,
        "clipVersion": 7,
        "mediaReferenceId": str(uuid.uuid5(uuid.UUID(CLIP_ID), f"7:sha256:{digest}")),
        "loggedStartFrame": 0,
        "loggedEndFrame": 8,
    }
    assert result["audioStartOffset"] == (
        offset if case in {"signed", "zero"} else None
    )
    clock = None if case == "wrong-order" else record["transcriptClock"]
    assert result["transcriptClock"] == clock
    # Legacy captions are audio-relative and unaffected by bad or absent offset.
    assert verified_transcript_clock(folder, pin, cast(MediaInspection, media)) == clock
    assert verified_presentation_clock(folder, pin, cast(MediaInspection, media)) == (
        clock,
        result["audioStartOffset"],
    )


def test_exact_cached_cut_clock_rejects_media_changed_during_probe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import vera_timeline_agent.research_cut_binding as binder

    source = _cut(tmp_path / "source")
    record = _commit_timing(source, offset=OFFSET)
    root = tmp_path / "Media"
    pin = {**SNAPSHOT, "clipVersion": 7}
    folder = copy_cut(
        source, pin, research_clip_folder(root, pin), require_revision=True
    )

    def probe(*_args: object, **_kwargs: object) -> SimpleNamespace:
        path = folder / f"{CLIP_ID}.mp4"
        data = path.read_bytes()
        path.write_bytes(data + b"changed")
        path.write_bytes(data)
        return SimpleNamespace(
            content_hash="sha256:" + record["transcriptClock"]["mediaSha256"],
            video_frames=[None] * 8,
            rate=Fraction(24000, 1001),
        )

    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", probe)
    with pytest.raises(ValueError, match="changed during inspection"):
        read_cached_cut_clock(root, IDENTITY, MediaTools())


def test_copy_verifies_selection_and_existing_bytes(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    cut = _cut(root / "research")
    (cut / ".DS_Store").write_bytes(b"Finder metadata")
    dest = root / "timeline"
    copied = copy_cut(cut, SNAPSHOT, dest)
    assert not (copied / ".DS_Store").exists()
    assert copy_cut(cut, SNAPSHOT, dest) == copied
    assert verify_cut(cut, SNAPSHOT)[1] == verify_cut(copied, SNAPSHOT)[1]
    wrong = {
        **SNAPSHOT,
        "loggedSelection": {**SNAPSHOT["loggedSelection"], "exportEndMs": 1200},
    }
    with pytest.raises(ValueError, match="frozen clip selection"):
        verify_cut(copied, wrong)
    (copied / f"{CLIP_ID}.mp4").write_bytes(b"changed")
    with pytest.raises(ValueError, match="byte verification"):
        copy_cut(cut, SNAPSHOT, dest)
    assert (cut / f"{CLIP_ID}.mp4").read_bytes() == f"{CLIP_ID}.mp4".encode()


def _set_revision(folder: Path, version: object) -> None:
    manifest = folder / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    record["clipVersion"] = version
    manifest.write_text(json.dumps(record))


def test_strict_revision_copy_reverifies_existing_destination(tmp_path: Path) -> None:
    cut = _cut(tmp_path / "research")
    pin = {**SNAPSHOT, "clipVersion": 7}
    # Historical visual cuts are still readable, but not eligible for audio.
    verify_cut(cut, pin)
    with pytest.raises(ValueError, match="frozen clip revision"):
        copy_cut(cut, pin, tmp_path / "cache", require_revision=True)
    _set_revision(cut, 7)
    dest = tmp_path / "cache"
    copied = copy_cut(cut, pin, dest, require_revision=True)
    assert copy_cut(cut, pin, dest, require_revision=True) == copied
    _set_revision(copied, 6)
    with pytest.raises(ValueError, match="frozen clip revision"):
        copy_cut(cut, pin, dest, require_revision=True)
    # A contradictory producer revision is rejected by visual verification too.
    with pytest.raises(ValueError, match="frozen clip revision"):
        verify_cut(copied, pin)
    assert verify_cut(cut, pin, require_revision=True)[0].is_file()


@pytest.mark.parametrize("remove_revision", [False, True])
def test_strict_revision_copy_refuses_changed_staged_manifest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, remove_revision: bool
) -> None:
    cut = _cut(tmp_path / "research")
    pin = {**SNAPSHOT, "clipVersion": 7}
    _set_revision(cut, 7)
    original_copytree = shutil.copytree

    def changed_copy(
        src: Path,
        dst: Path,
        *,
        symlinks: bool,
        ignore: Callable[[str, list[str]], Iterable[str]],
    ) -> Path:
        result = original_copytree(src, dst, symlinks=symlinks, ignore=ignore)
        if remove_revision:
            manifest = dst / f"{CLIP_ID}.json"
            record = json.loads(manifest.read_text())
            del record["clipVersion"]
            manifest.write_text(json.dumps(record))
        else:
            _set_revision(dst, 6)
        return result

    monkeypatch.setattr(shutil, "copytree", changed_copy)
    dest = tmp_path / "cache"
    with pytest.raises(ValueError, match="frozen clip revision"):
        copy_cut(cut, pin, dest, require_revision=True)
    assert list(dest.iterdir()) == []
    verify_cut(cut, pin, require_revision=True)


@pytest.mark.parametrize("materialize", [True, False])
def test_visual_resolve_prefers_revisioned_export_but_retains_legacy_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, materialize: bool
) -> None:
    from vera_timeline_agent import research_authoring_media as authoring

    pin = {**SNAPSHOT, "clipVersion": 7}
    root = tmp_path / "Media"
    export = tmp_path / "exports"
    export.mkdir()
    legacy = _cut(export / CLIP_ID)
    revisioned = _cut(export / f"{CLIP_ID}-v7")
    _set_revision(revisioned, 7)
    seen: list[Path] = []

    def binding(
        row: Json, folder: Path, _tools: MediaTools, *, require_revision: bool = False
    ) -> tuple[Path, object, Json]:
        seen.append(folder)
        video, _digest = verify_cut(folder, pin, require_revision=require_revision)
        row["frameBinding"] = {}
        return video, object(), {"sourceFrameMap": {}}

    monkeypatch.setattr(authoring, "bind_research_cut", binding)
    request = {
        "pin": pin,
        "action": "resolve",
        "materialize": materialize,
        "rowId": "row",
        "payloadId": "payload",
    }
    authoring.resolve(root, export, request)
    directory = research_clip_folder(root, pin)
    if materialize:
        assert seen[0].parent == directory
        verify_cut(seen[0], pin, require_revision=True)
    else:
        assert seen[0] == revisioned
    # Existing project-local historical copies remain the first choice.
    historical_root = tmp_path / "Historical Media"
    historical = copy_cut(legacy, pin, research_clip_folder(historical_root, pin))
    authoring.resolve(historical_root, export, request)
    assert seen[-1] == historical


@pytest.mark.slow
@pytest.mark.parametrize("action", ["resolve", "read_cut_clock"])
def test_resolve_worker_sigterm_reaps_active_probe_and_allows_retry(
    tmp_path: Path,
    action: str,
) -> None:
    """Exercise the actual CLI entrypoint and a child blocked inside MediaTools."""
    root = tmp_path.resolve()
    media = root / "Media"
    export = root / "exports"
    export.mkdir()
    cut = _cut(export / CLIP_ID)
    pin = {**SNAPSHOT, "clipVersion": 7}
    video = cut / f"{CLIP_ID}.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=64x64:rate=24",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono",
            "-t",
            "0.5",
            "-vf",
            "setsar=1",
            "-c:v",
            "libx264",
            "-threads",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-c:a",
            "aac",
            str(video),
        ],
        check=True,
        timeout=20,
    )
    manifest = cut / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    artifact = next(a for a in record["artifacts"] if a["name"] == video.name)
    artifact.update(
        byteSize=video.stat().st_size,
        sha256=hashlib.sha256(video.read_bytes()).hexdigest(),
    )
    manifest.write_text(json.dumps(record))
    if action == "read_cut_clock":
        record = _commit_timing(
            cut, offset=OFFSET, frame_count=12, duration=Fraction(1, 24)
        )
        cut = copy_cut(
            cut, pin, research_clip_folder(media, pin), require_revision=True
        )
    before = {p.name: p.read_bytes() for p in cut.iterdir()}
    fake_bin = root / "bin"
    fake_bin.mkdir()
    marker = root / "probe-started"
    probe = fake_bin / "ffprobe"
    probe_script = (
        "import os, signal\n"
        "from pathlib import Path\n"
        f"marker = Path({str(marker)!r})\n"
        "signal.alarm(15)\n"
        "staged = marker.with_suffix('.tmp')\n"
        "staged.write_text(str(os.getpid()))\n"
        "staged.replace(marker)\n"
        "signal.pause()\n"
    )
    probe.write_text(
        "#!/bin/sh\nexec "
        + shlex.quote(sys.executable)
        + " -c "
        + shlex.quote(probe_script)
        + "\n"
    )
    probe.chmod(0o700)
    command = [
        sys.executable,
        "-m",
        "vera_timeline_agent.research_authoring_media",
        str(media),
        str(export),
    ]
    request = (
        json.dumps(
            {
                "action": "resolve",
                "pin": pin,
                "rowId": "row",
                "payloadId": "payload",
                "materialize": False,
            }
            if action == "resolve"
            else {"action": "read_cut_clock", **IDENTITY}
        ).encode()
        + b"\n"
    )
    with subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={**os.environ, "PATH": str(fake_bin) + os.pathsep + os.environ["PATH"]},
    ) as worker:
        probe_pid = None
        try:
            assert worker.stdin is not None
            worker.stdin.write(request)
            worker.stdin.flush()
            deadline = time.monotonic() + 5
            while not marker.exists():
                assert worker.poll() is None, "worker exited before starting the probe"
                assert time.monotonic() < deadline, "probe never started"
                time.sleep(0.02)
            probe_pid = int(marker.read_text())
            worker.terminate()
            stdout, stderr = worker.communicate(timeout=5)
            assert worker.returncode == 4, stderr.decode(errors="replace")
            assert stdout == b""
            with pytest.raises(ProcessLookupError):
                os.kill(probe_pid, 0)
            probe_pid = None
        finally:
            if worker.poll() is None:
                worker.kill()
            if probe_pid is not None:
                with suppress(ProcessLookupError):
                    os.kill(probe_pid, signal.SIGKILL)
            worker.communicate(timeout=5)

    assert media.exists() == (action == "read_cut_clock")
    assert {p.name: p.read_bytes() for p in cut.iterdir()} == before
    retry = subprocess.run(command, input=request, capture_output=True, timeout=20)
    assert retry.returncode == 0, retry.stderr.decode(errors="replace")
    result = json.loads(retry.stdout)
    assert result["binding"]["loggedEndFrame"] == 12
    if action == "read_cut_clock":
        assert result["pin"] == pin
        assert result["audioStartOffset"] == OFFSET
        assert result["transcriptClock"] == record["transcriptClock"]
    assert media.exists() == (action == "read_cut_clock")
    assert {p.name: p.read_bytes() for p in cut.iterdir()} == before


def test_failed_clip_uses_label_and_logged_duration_without_claiming_frames() -> None:
    row: Json = {
        "researchClip": {
            **SNAPSHOT,
            "video": {**SNAPSHOT["video"], "title": "Missing\npublic source"},
        },
        "payload": {"kind": "visual", "pictureKind": "unresolved_visual"},
    }
    failed_fetch_slate(row)
    assert row["payload"]["source"] == {
        "kind": "intentional_placeholder",
        "text": "Unavailable: Missing public source",
    }
    assert row["visualOnlyTiming"] == {
        "kind": "visual_only",
        "durationOverrideMs": 1012,
    }
    assert "frameBinding" not in row


def test_bound_research_use_range_survives_rebinding_without_changing_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A verified full cut is reused; placements keep separate inward intervals."""
    import vera_timeline_agent.research_cut_binding as binder

    digest = "sha256:" + "a" * 64
    probe = "sha256:" + "b" * 64
    video = tmp_path / f"{CLIP_ID}.mp4"
    video.write_bytes(b"synthetic inspected fixture")
    monkeypatch.setattr(
        binder, "verify_cut", lambda _folder, _snap, **_kwargs: (video, digest)
    )
    media = SimpleNamespace(
        content_hash=digest,
        probe_hash=probe,
        video_frames=[None] * 96,
        video={},
        audio={"index": 1, "sample_rate": 48000},
        audio_origin=Fraction(0),
        audio_hash="sha256:" + "c" * 64,
        rate=Fraction(24),
        pts_origin=Fraction(0),
        time_base=Fraction(1, 24),
    )
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(binder, "inspect_media", lambda *_args, **_kwargs: media)
    snapshot = {**SNAPSHOT, "clipVersion": 7}
    first: Json = {
        "id": "00000000-0000-4000-8000-000000000021",
        "researchClip": snapshot,
        "payload": {"payloadId": "00000000-0000-4000-8000-000000000022"},
        "visualOnlyTiming": {
            "kind": "visual_only",
            "durationOverrideMs": 3000,
            "systemPreservedDefaultHold": True,
        },
    }
    second = json.loads(json.dumps(first))
    second["visualOnlyTiming"] = {"kind": "visual_only", "durationOverrideMs": 3100}
    second["id"] = "00000000-0000-4000-8000-000000000031"
    second["payload"]["payloadId"] = "00000000-0000-4000-8000-000000000032"
    binder.bind_research_cut(first, tmp_path, MediaTools())
    binder.bind_research_cut(second, tmp_path, MediaTools())
    assert first["frameBinding"] == second["frameBinding"]
    assert first["visualOnlyTiming"] == {
        "kind": "visual_only",
        "selectedSourceRange": {"startFrame": 0, "durationFrames": 96},
    }
    assert second["visualOnlyTiming"]["durationOverrideMs"] == 3100
    first["visualOnlyTiming"]["selectedSourceRange"] = {
        "startFrame": 24,
        "durationFrames": 36,
    }
    _, _, descriptor = bind_research_cut(first, tmp_path, MediaTools())
    assert descriptor["occurrenceSourceInFrame"] == 24
    assert descriptor["selectedSourceRange"] == {"startFrame": 24, "endFrame": 60}
    assert descriptor["logicalSourceBounds"] == {
        "startFrame": 0,
        "endFrame": 96,
        "frameRate": {"numerator": 24, "denominator": 1},
    }
    assert second["visualOnlyTiming"]["selectedSourceRange"] == {
        "startFrame": 0,
        "durationFrames": 96,
    }
    assert first["researchClip"] == second["researchClip"] == snapshot

    first["visualOnlyTiming"]["selectedSourceRange"] = {
        "startFrame": 24,
        "durationFrames": 73,
    }
    with pytest.raises(ValueError, match="outside the verified cut"):
        bind_research_cut(first, tmp_path, MediaTools())

    # A stale or substituted frame binding cannot silently retarget this use.
    first["visualOnlyTiming"]["selectedSourceRange"] = {
        "startFrame": 24,
        "durationFrames": 36,
    }
    forged = json.loads(json.dumps(first))
    forged["frameBinding"]["mediaReferenceId"] = "00000000-0000-4000-8000-000000000099"
    with pytest.raises(ValueError, match="does not match the verified cut"):
        bind_research_cut(forged, tmp_path, MediaTools())
    assert forged["visualOnlyTiming"]["selectedSourceRange"] == {
        "startFrame": 24,
        "durationFrames": 36,
    }


def test_narrated_occurrence_uses_actual_slot_and_independent_ranges(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import vera_timeline_agent.research_cut_binding as binder
    from vera_timeline_agent.prep_media import _narrated_research_occurrences

    snapshot = {**SNAPSHOT, "clipVersion": 7}
    digest = "sha256:" + "a" * 64
    probe = "sha256:" + "b" * 64
    video = tmp_path / "fixture.mp4"
    monkeypatch.setattr(binder, "verify_cut", lambda *_, **_kwargs: (video, digest))
    monkeypatch.setattr(MediaTools, "run", _synthetic_stream_inventory)
    monkeypatch.setattr(
        binder,
        "inspect_media",
        lambda *_args, **_kwargs: SimpleNamespace(
            content_hash=digest,
            probe_hash=probe,
            video_frames=[None] * 96,
            audio={"index": 1, "sample_rate": 48000},
            audio_origin=Fraction(0),
            audio_hash="sha256:" + "c" * 64,
            rate=Fraction(24000, 1001),
            pts_origin=Fraction(0),
            time_base=Fraction(1001, 24000),
        ),
    )
    clip: Json = {
        "id": "clip",
        "researchClip": snapshot,
        "payload": {"payloadId": "one"},
        "visualOnlyTiming": {},
    }
    bind_research_cut(clip, tmp_path, MediaTools())
    payloads = [
        dict(
            clip["payload"],
            payloadId=key,
            researchClip=snapshot,
            frameBinding=clip["frameBinding"],
            selectedSourceRange={"startFrame": start, "durationFrames": 12},
            sourceUsage={"sourceInFrame": start},
        )
        for key, start in [("one", 12), ("two", 36)]
    ]
    sequence = {
        "id": "seq",
        "slots": [
            {"kind": "content", "id": key, "payload": payload}
            for key, payload in zip(["slot-one", "slot-two"], payloads, strict=True)
        ],
    }
    row = {
        "type": "narration",
        "state": "active",
        "primaryVisualSequence": sequence,
        "attachedFootage": {"clip": clip},
        "unattachedVisuals": [{"payload": payloads[0]}],
    }
    document = {"activeDraft": {"blocks": [row, dict(row, state="inactive")]}}
    frozen = json.dumps(document)
    results = [
        bind_narrated_research_cut(payload, owner, tmp_path, MediaTools())[2]
        for payload, owner in _narrated_research_occurrences(document)
    ]
    assert [item["owner"]["slotId"] for item in results] == ["slot-one", "slot-two"]
    assert [item["selectedSourceRange"] for item in results] == [
        {"startFrame": 12, "endFrame": 24},
        {"startFrame": 36, "endFrame": 48},
    ]
    assert results[0]["logicalSourceBounds"]["frameRate"] == {
        "numerator": 24000,
        "denominator": 1001,
    }
    assert json.dumps(document) == frozen
    with pytest.raises(ValueError, match="needs a verified binding"):
        bind_narrated_research_cut(
            dict(payloads[0], frameBinding=None),
            results[0]["owner"],
            tmp_path,
            MediaTools(),
        )

    pinned = dict(
        payloads[0],
        selectedSourceRange={"startFrame": 0, "durationFrames": 48},
        sourceUsage={"sourceOutFrame": 48},
    )
    resolved = bind_narrated_research_cut(
        pinned, results[0]["owner"], tmp_path, MediaTools()
    )[2]
    assert resolved["occurrenceSourceInFrame"] == 0
    assert resolved["selectedSourceRange"] == {"startFrame": 0, "endFrame": 48}
    for bad in (
        dict(pinned, sourceUsage={"sourceOutFrame": 47}),
        dict(pinned, sourceUsage={"sourceInFrame": 0, "sourceOutFrame": 48}),
        dict(pinned, selectedSourceRange={"startFrame": 1, "durationFrames": 47}),
        dict(pinned, source={"kind": "media_reference", "mediaReferenceId": "wrong"}),
    ):
        with pytest.raises(ValueError, match="differs from its saved range or binding"):
            bind_narrated_research_cut(bad, results[0]["owner"], tmp_path, MediaTools())


def _narrated(payload: Json, **row: object) -> Json:
    slot = {"id": "slot", "kind": "content", "payload": payload}
    narration = {
        "id": "row",
        "type": "narration",
        "state": "active",
        "primaryVisualSequence": {"id": "sequence", "slots": [slot]},
        **row,
    }
    return {"activeDraft": {"blocks": [narration]}}


def test_only_a_wholly_unbound_narrated_use_waits_for_its_first_binding() -> None:
    from vera_timeline_agent.prep_media import _check_narrated_research

    snapshot = {**SNAPSHOT, "video": {**SNAPSHOT["video"], "title": "Updated clip"}}
    unbound = {
        "researchClip": snapshot,
        "pictureKind": "unresolved_visual",
        "sourceUsage": None,
    }
    clip = {"researchClip": snapshot, "visualOnlyTiming": {}}
    # Rows without any Research clip are none of this check's business.
    _check_narrated_research(_narrated({"kind": "on_camera"}))
    _check_narrated_research(_narrated({"kind": "visual", "pictureKind": "image"}))
    _check_narrated_research(_narrated(unbound))
    _check_narrated_research(_narrated(unbound, attachedFootage={"clip": clip}))

    trimmed = {"startFrame": 1, "durationFrames": 2}
    other = {**snapshot, "clipVersion": 2}
    for document in (
        # Leftover claims about earlier media are never completed with new media.
        _narrated({**unbound, "pictureKind": "clip"}),
        _narrated({**unbound, "selectedSourceRange": trimmed}),
        _narrated({**unbound, "sourceUsage": {"sourceInFrame": 1}}),
        # The attached note and the slot that is built from it must agree.
        _narrated(unbound, attachedFootage={"clip": {**clip, "researchClip": other}}),
        _narrated(
            unbound,
            attachedFootage={
                "clip": {**clip, "visualOnlyTiming": {"selectedSourceRange": trimmed}}
            },
        ),
        _narrated({"kind": "on_camera"}, attachedFootage={"clip": clip}),
    ):
        with pytest.raises(ValueError, match="RESEARCH_MEDIA_UNRESOLVED"):
            _check_narrated_research(document)


@pytest.mark.slow
def test_cached_numbered_research_cut_reaches_delivery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Run real Prep Media, compile and verify both package representations."""
    import subprocess
    import wave
    from functools import partial

    import opentimelineio as otio  # type: ignore[import-untyped]
    from vera_timeline_agent import prep_media_inputs
    from vera_timeline_agent.build_compiler_bridge import invoke_bridge
    from vera_timeline_agent.media_preparation import _prepare_media
    from vera_timeline_agent.prep_media import prepare_project
    from vera_timeline_agent.v2_package import build_v2_package

    fixture_path = (
        Path(__file__).parent
        / "data/authoring_v2/issue_173/compiler"
        / "visual-only-image-still-25fps-default.input.golden.json"
    )
    fixture = json.loads(fixture_path.read_bytes())
    document, dependencies = fixture["document"], fixture["dependencies"]
    first = document["activeDraft"]["blocks"][0]
    snapshot = {
        **SNAPSHOT,
        "clipVersion": 7,
        "researchProjectId": CLIP_ID,
        "catalogVideoId": CLIP_ID,
        "video": {
            **SNAPSHOT["video"],
            "canonicalUrl": "https://youtu.be/abcdefghijk",
            "title": "Generated numbered cut",
        },
        "loggedSelection": {
            **SNAPSHOT["loggedSelection"],
            "trackId": CLIP_ID,
            "firstSegmentId": CLIP_ID,
            "lastSegmentId": CLIP_ID,
            "exportStartMs": 0,
            "exportEndMs": 334,
            "transcriptStartMs": 0,
            "transcriptEndMs": 300,
            "timingPrecision": "cue",
            "text": "Generated caption",
        },
        "englishText": "Generated caption",
    }
    first["researchClip"] = snapshot
    second = json.loads(json.dumps(first))
    second.update(id="00000000-0000-4000-8000-000000000031", orderKey="b0")
    second["payload"]["payloadId"] = "00000000-0000-4000-8000-000000000032"
    flat = json.loads(fixture_path.with_name("flat.input.golden.json").read_bytes())
    narrated = flat["document"]["activeDraft"]["blocks"][0]
    narrated["orderKey"] = second["orderKey"]
    slot = narrated["primaryVisualSequence"]["slots"][0]
    anchor = dict(slot["boundaryBefore"])
    document["activeDraft"]["blocks"] = [first, narrated]
    dependencies["timeline"]["frameRate"] = {"numerator": 24000, "denominator": 1001}
    dependencies["occurrenceResolutions"] = []
    dependencies["preparedMedia"] = []

    project = tmp_path / "project"
    media_root = project / "Media"
    media_root.mkdir(parents=True)
    export = tmp_path / "export"
    export.mkdir()
    video = export / f"{CLIP_ID}.mp4"
    # A distinct brightness in each decoded frame allows byte-level inspection
    # of both delivered occurrence ranges after real transcode.
    source_frames = b"".join(
        bytes([32 + index * 24]) * (64 * 64 * 3) for index in range(8)
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            "64x64",
            "-framerate",
            "24000/1001",
            "-i",
            "pipe:0",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono",
            "-vf",
            "scale=out_color_matrix=bt709,setsar=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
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
            "-c:a",
            "aac",
            "-shortest",
            str(video),
        ],
        input=source_frames,
        check=True,
    )
    srt = export / f"{CLIP_ID}.en.srt"
    srt.write_text("1\n00:00:00,000 --> 00:00:00,300\nGenerated caption\n")
    (export / f"{CLIP_ID}.json").write_text(
        json.dumps(
            {
                **cut_identity(snapshot),
                "artifacts": [
                    {
                        "name": path.name,
                        "byteSize": path.stat().st_size,
                        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    }
                    for path in [video, srt]
                ],
            }
        ),
    )
    cache = copy_cut(export, snapshot, research_clip_folder(media_root, snapshot))
    for row, start, end in [(first, 2, 5), (second, 5, 7)]:
        bind_research_cut(row, cache, MediaTools())
        row["visualOnlyTiming"]["selectedSourceRange"] = {
            "startFrame": start,
            "durationFrames": end - start,
        }
    slot["payload"] = {
        **second["payload"],
        "researchClip": snapshot,
        "frameBinding": second["frameBinding"],
        "selectedSourceRange": second["visualOnlyTiming"]["selectedSourceRange"],
        "sourceUsage": {"sourceInFrame": 5},
    }
    sound = media_root / "narration.wav"
    with wave.open(str(sound), "wb") as wav:
        wav.setparams((1, 3, 48000, 4004, "NONE", "not compressed"))
        wav.writeframes(bytes(4004 * 3))
    timing = flat["dependencies"]["narrationTimingMaps"][0]
    timing["tokens"][0]["audibleEnd"] = {"numerator": 1, "denominator": 24}
    digest = "sha256:" + hashlib.sha256(sound.read_bytes()).hexdigest()
    timing["audioHash"] = timing["audio"]["audioHash"] = digest
    timing["audio"]["durationSamples"] = 4004
    dependencies["narrationTimingMaps"] = [timing]
    dependencies["document"]["textHash"] = flat["dependencies"]["document"]["textHash"]
    script = tmp_path / "script.json"
    script.write_text(json.dumps(document))
    inputs = tmp_path / "dependencies"
    inputs.mkdir()
    (inputs / "compiler-dependencies.json").write_text(json.dumps(dependencies))
    (inputs / "media-paths.json").write_text(
        json.dumps({f"source:{timing['narrationAssetId']}": str(sound)})
    )

    # Use the same generated-media qualification mode as the installed-tool
    # tests. The public Prep Media path still requires a qualified toolset.
    monkeypatch.setattr(
        prep_media_inputs,
        "prepare_media",
        partial(_prepare_media, qualification_run=True),
    )

    def acquire(_: Json) -> Path:
        pytest.fail("The saved occurrence must reuse its verified project cut")

    def prepare() -> Path:
        return prepare_project(
            script, inputs, project, acquire=acquire, narration=lambda *_: None
        )

    prepared = prepare()
    assert prepare() == prepared
    assert json.loads(script.read_bytes()) == document
    assert (
        hashlib.sha256(video.read_bytes()).digest()
        == hashlib.sha256((cache / video.name).read_bytes()).digest()
    )

    frozen = prepared / "script.json"
    assert (
        json.loads(frozen.read_bytes())["activeDraft"]["blocks"][1][
            "primaryVisualSequence"
        ]["slots"][0]["boundaryBefore"]
        == anchor
    )
    settings = prepared / "compiler-dependencies.json"
    result = invoke_bridge("compile", frozen, settings).result
    manifest = tmp_path / "manifest.json"
    report = tmp_path / "report.json"
    manifest.write_text(result["manifestJson"])
    report.write_text(result["reportJson"])
    package = tmp_path / "delivery"
    built = build_v2_package(
        manifest,
        report,
        frozen,
        settings,
        package,
        media_paths={
            key: Path(value)
            for key, value in json.loads(
                (prepared / "media-paths.json").read_bytes()
            ).items()
        },
        preparation_paths={
            key: Path(value)
            for key, value in json.loads(
                (prepared / "preparation-paths.json").read_bytes()
            ).items()
        },
    )
    build_root = built.project_root / "Builds" / built.build_id
    timeline = otio.adapters.read_from_file(str(build_root / "timeline.otio"))
    clips = [clip for track in timeline.video_tracks() for clip in track.find_clips()]
    assert [
        (clip.source_range.start_time.value, clip.source_range.duration.value)
        for clip in clips
    ] == [(2, 3), (5, 2)]
    view = json.loads((build_root / "delivery-view.json").read_bytes())
    footage_events = [
        event for event in view["events"] if event["kind"] == "primary_visual"
    ]
    assert [
        (event["sourceRange"]["startFrame"], event["sourceRange"]["durationFrames"])
        for event in footage_events
    ] == [(2, 3), (5, 2)]
    prepared_ranges = [
        (
            item["selectedSourceRange"]["startFrame"],
            item["selectedSourceRange"]["endFrame"],
        )
        for item in json.loads(settings.read_bytes())["occurrenceResolutions"]
    ]
    assert prepared_ranges == [(2, 5), (5, 7)]
    sources = {source["id"]: source["path"] for source in view["sources"]}
    for clip, event, expected in zip(
        clips, footage_events, ([2, 3, 4], [5, 6]), strict=True
    ):
        assert sources[event["sourceId"]] == clip.media_reference.target_url
        path = package / clip.media_reference.target_url
        decoded = subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(path),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ]
        )
        decoded_numbers = [
            round((decoded[offset] - 32) / 24)
            for offset in range(0, len(decoded), 64 * 64 * 3)
        ]
        start = int(clip.source_range.start_time.value)
        duration = int(clip.source_range.duration.value)
        assert decoded_numbers[start : start + duration] == expected
