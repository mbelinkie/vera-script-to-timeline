"""Generated whole-source previews, not authored trim or Library transport."""

from __future__ import annotations

import dataclasses
import hashlib
import json
import subprocess
import sys
import threading
import wave
from fractions import Fraction
from pathlib import Path

import pytest
from PIL import Image
from test_local_media_import import _uuid
from test_prep_media_research_still import _case
from test_research_authoring_media import CLIP_ID, SNAPSHOT, _real_cut
from vera_timeline_agent.local_media_import import FFmpegDecoder, import_local_media
from vera_timeline_agent.local_media_import_model import (
    ClipUse,
    ImportModelError,
    LocalImportApproval,
)
from vera_timeline_agent.media_preparation import (
    MediaPreparationError,
    MediaTools,
)
from vera_timeline_agent.prep_media_research_still import materialize_research_still
from vera_timeline_agent.research_cut_binding import (
    Json,
    _frame_binding,
    bind_research_cut,
)
from vera_timeline_agent.script_preview_media import (
    PreviewClock,
    PreviewSource,
    prepare_preview,
    resolve_kept_still_source,
    resolve_local_source,
    resolve_research_source,
)


def _sha(path: Path) -> str:
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def _photo(path: Path) -> PreviewSource:
    Image.new("RGBA", (2400, 1200), (40, 90, 120, 123)).save(path)
    return PreviewSource(path, _sha(path), path.stat().st_size, "photo", 2400, 1200)


def test_clock_and_key_are_source_local(tmp_path: Path) -> None:
    clock = PreviewClock(120, Fraction(24000, 1001), Fraction(5), Fraction(5), 0, 1)
    assert clock.start_seconds(7) == Fraction(7007, 24000)
    assert clock.samples == 240240
    assert clock.gop == 12
    with pytest.raises(ValueError):
        clock.start_seconds(120)
    source = PreviewSource(
        tmp_path / "a.mp4", "sha256:" + "1" * 64, 10, "clip", 1920, 1080, clock
    )
    assert source.key == dataclasses.replace(source, path=tmp_path / "b.mp4").key
    assert (
        source.key != dataclasses.replace(source, content_hash="sha256:" + "2" * 64).key
    )
    with pytest.raises(ValueError):
        dataclasses.replace(source, content_hash="not a digest")
    with pytest.raises(ValueError):
        dataclasses.replace(source, clock=dataclasses.replace(clock, rate=Fraction(0)))


def test_photo_dimensions_alpha_and_unchanged_original(tmp_path: Path) -> None:
    source = _photo(tmp_path / "original.png")
    (output,) = prepare_preview(source, tmp_path / "preview", MediaTools())
    with Image.open(output) as photo:
        assert photo.size == (1920, 960)
        assert photo.mode == "RGBA"
        pixel = photo.getpixel((0, 0))
        assert isinstance(pixel, tuple) and pixel[3] == 123
    assert _sha(source.path) == source.content_hash


def test_photo_orientation(tmp_path: Path) -> None:
    path = tmp_path / "rotated.jpg"
    image = Image.new("RGB", (1200, 2400), "red")
    exif = image.getexif()
    exif[274] = 6
    image.save(path, exif=exif)
    source = PreviewSource(path, _sha(path), path.stat().st_size, "photo", 1200, 2400)
    (output,) = prepare_preview(source, tmp_path / "preview", MediaTools())
    with Image.open(output) as photo:
        assert photo.size == (1920, 960)
        assert photo.getexif().get(274) is None


def test_changed_same_size_and_cancel_remove_only_staging(tmp_path: Path) -> None:
    source = _photo(tmp_path / "original.png")
    before = source.path.read_bytes()
    staging = tmp_path / "preview"
    source.path.write_bytes(before[:-1] + bytes([before[-1] ^ 1]))
    with pytest.raises(ValueError, match="bytes changed"):
        prepare_preview(source, staging, MediaTools())
    assert not staging.exists()
    assert source.path.exists()
    source.path.write_bytes(before)
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(MediaPreparationError, match="cancelled"):
        prepare_preview(source, staging, MediaTools(cancel=cancel))
    assert not staging.exists()
    assert source.path.read_bytes() == before
    staging.mkdir()
    (staging / "unrelated").write_text("preserve")
    with pytest.raises(FileExistsError):
        prepare_preview(source, staging, MediaTools())
    assert (staging / "unrelated").read_text() == "preserve"


def test_retained_kept_still_requires_fresh_exact_pin(tmp_path: Path) -> None:
    snapshot, reader = _case()
    root = tmp_path / "Media"
    materialized = materialize_research_still(snapshot, root, reader=reader)
    result = resolve_kept_still_source(
        root, snapshot, reader.item, reader.manifest, MediaTools()
    )
    assert result.path == materialized.original_path
    assert result.content_hash == materialized.original_hash
    assert (result.width, result.height) == (8, 6)
    with pytest.raises(ValueError):
        resolve_kept_still_source(
            root, snapshot, {**reader.item, "version": 9}, reader.manifest, MediaTools()
        )
    materialized.original_path.unlink()
    with pytest.raises(FileNotFoundError):
        resolve_kept_still_source(
            root, snapshot, reader.item, reader.manifest, MediaTools()
        )


@pytest.mark.slow
def test_local_photo_uses_authorized_receipt_and_saved_reference(
    tmp_path: Path,
) -> None:
    source_root, project_root, state = (
        tmp_path / "source",
        tmp_path / "project",
        tmp_path / "state",
    )
    for root in (source_root, project_root, state):
        root.mkdir(mode=0o700)
    path = source_root / "still.png"
    Image.new("RGB", (64, 32)).save(path)
    approval = LocalImportApproval(
        project_id=_uuid(1),
        import_id=_uuid(2),
        asset_id=_uuid(3),
        media_reference_id=_uuid(4),
        source_root_id="trusted_operator",
        source_root=source_root,
        project_root=project_root,
        source_segments=("still.png",),
        expected_content_hash=_sha(path),
        expected_size_bytes=path.stat().st_size,
        max_size_bytes=100000,
        minimum_free_bytes=0,
        kind="image",
    )
    import_local_media(
        approval,
        state_root=state,
        authorize=lambda _: True,
        decoder=FFmpegDecoder(),
        clone=lambda _src, _dst: False,
    )

    def resolve(allowed: bool) -> PreviewSource:
        return resolve_local_source(
            approval,
            state_root=state,
            project_id=approval.project_id,
            media_reference_id=approval.media_reference_id,
            tools=MediaTools(),
            authorize=lambda _: allowed,
        )

    with pytest.raises(ImportModelError):
        resolve(False)
    with pytest.raises(ValueError):
        resolve_local_source(
            approval,
            state_root=state,
            project_id=_uuid(9),
            media_reference_id=approval.media_reference_id,
            tools=MediaTools(),
            authorize=lambda _: True,
        )
    result = resolve(True)
    assert result.path == project_root / approval.project_relative_locator
    assert result.content_hash == _sha(path)
    result.path.write_bytes(b"changed")
    with pytest.raises(ImportModelError):
        resolve(True)


@pytest.mark.slow
def test_research_cut_exact_binding_and_preview(tmp_path: Path) -> None:
    root = tmp_path / "Media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _real_cut(
        parent / "placeholder", manifest_clock=None, committed_clock=None
    )
    folder = parent / digest
    (parent / "placeholder").rename(folder)
    binding = _frame_binding(SNAPSHOT, "sha256:" + digest, 8)
    source = resolve_research_source(root, None, SNAPSHOT, binding, MediaTools())
    assert source.clock is not None
    assert source.clock.rate == Fraction(24000, 1001)
    assert source.clock.frame_count == 8
    video, sound = prepare_preview(source, tmp_path / "preview", MediaTools())
    assert video.stat().st_size > 0
    with wave.open(str(sound), "rb") as wav:
        assert wav.getnframes() == 16016
        assert wav.getframerate() == 48000
    with pytest.raises(ValueError, match="Saved binding"):
        resolve_research_source(
            root, None, SNAPSHOT, {**binding, "loggedEndFrame": 7}, MediaTools()
        )
    assert _sha(source.path) == source.content_hash


@pytest.mark.slow
def test_verified_video_only_research_cut_binds_and_previews_without_sound(
    tmp_path: Path,
) -> None:
    root = tmp_path / "Media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    folder = parent / "placeholder"
    _real_cut(folder, manifest_clock=None, committed_clock=None)
    video = folder / f"{CLIP_ID}.mp4"
    silent = folder / "silent.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(video),
            "-map",
            "0:v:0",
            "-c",
            "copy",
            "-an",
            str(silent),
        ],
        check=True,
    )
    silent.replace(video)
    manifest = folder / f"{CLIP_ID}.json"
    record = json.loads(manifest.read_text())
    digest = _sha(video).removeprefix("sha256:")
    artifact = next(a for a in record["artifacts"] if a["name"] == video.name)
    artifact.update(byteSize=video.stat().st_size, sha256=digest)
    manifest.write_text(json.dumps(record))
    target = parent / digest
    folder.rename(target)
    row: Json = {
        "id": _uuid(21),
        "payload": {"payloadId": _uuid(22), "audioPolicy": "mute"},
        "researchClip": SNAPSHOT,
        "visualOnlyTiming": {"kind": "visual_only"},
    }
    _, inspected, descriptor = bind_research_cut(
        row, target, MediaTools(), require_revision=True
    )
    assert inspected.audio is None
    assert descriptor["sourceFrameMap"]["sourceAudioStreamMappings"] == []
    assert row["payload"]["audioPolicy"] == "mute"
    assert row["frameBinding"] == _frame_binding(SNAPSHOT, "sha256:" + digest, 8)
    source = resolve_research_source(
        root, None, SNAPSHOT, row["frameBinding"], MediaTools()
    )
    assert source.clock is not None and source.clock.audio_index is None
    (picture,) = prepare_preview(source, tmp_path / "preview", MediaTools())
    assert picture.stat().st_size > 0
    assert not picture.with_name("sound.wav").exists()


@pytest.mark.slow
def test_video_scaled_and_delayed_sound_on_video_clock(tmp_path: Path) -> None:
    source_root, project_root, state = (
        tmp_path / "source",
        tmp_path / "project",
        tmp_path / "state",
    )
    for root in (source_root, project_root, state):
        root.mkdir(mode=0o700)
    path = source_root / "original.mov"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30000/1001:duration=1",
            "-itsoffset",
            "0.2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:sample_rate=48000:duration=0.4",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c:v",
            "libx264",
            "-threads",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "setsar=1,drawbox=x=0:y=0:w=128:h=128:color=red:t=fill:enable='between(n,10,19)'"
            ",setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-c:a",
            "pcm_s16le",
            "-channel_layout",
            "mono",
            str(path),
        ],
        check=True,
    )
    tools = MediaTools()
    approval = LocalImportApproval(
        project_id=_uuid(1),
        import_id=_uuid(2),
        asset_id=_uuid(3),
        media_reference_id=_uuid(4),
        source_root_id="trusted_operator",
        source_root=source_root,
        project_root=project_root,
        source_segments=("original.mov",),
        expected_content_hash=_sha(path),
        expected_size_bytes=path.stat().st_size,
        max_size_bytes=20_000_000,
        minimum_free_bytes=0,
        kind="clip",
        clip_use=ClipUse(15, 20),
    )
    import_local_media(
        approval,
        state_root=state,
        authorize=lambda _: True,
        decoder=FFmpegDecoder(),
        clone=lambda _src, _dst: False,
    )
    source = resolve_local_source(
        approval,
        state_root=state,
        project_id=approval.project_id,
        media_reference_id=approval.media_reference_id,
        tools=tools,
        authorize=lambda _: True,
    )
    assert source.path == project_root / approval.project_relative_locator
    assert source.clock is not None
    assert source.clock.frame_count == 30
    assert source.clock.gop == 15
    video, sound = prepare_preview(source, tmp_path / "preview", tools)
    frames = json.loads(
        tools.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_frames",
                "-show_entries",
                "frame=key_frame,width,height",
                "-of",
                "json",
                str(video),
            ]
        )
    )["frames"]
    assert len(frames) == 30
    assert {(f["width"], f["height"]) for f in frames} == {(960, 540)}
    assert [i for i, f in enumerate(frames) if f["key_frame"]] == [0, 15]
    marker = tools.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(video),
            "-vf",
            "select=eq(n\\,15),crop=2:2:10:10",
            "-frames:v",
            "1",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    assert len(marker) == 12
    assert marker[0] > 200 and marker[1] < 50 and marker[2] < 50
    with wave.open(str(sound), "rb") as wav:
        assert wav.getnframes() == 48048
        assert wav.readframes(9500) == b"\0" * 19000
        assert any(wav.readframes(2000))
        wav.setpos(30000)
        assert wav.readframes(1000) == b"\0" * 2000
    assert _sha(path) == source.content_hash == _sha(source.path)


@pytest.mark.slow
def test_clip_preview_encodes_with_the_fast_preset(tmp_path: Path) -> None:
    root = tmp_path / "Media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _real_cut(
        parent / "placeholder", manifest_clock=None, committed_clock=None
    )
    (parent / "placeholder").rename(parent / digest)
    source = resolve_research_source(
        root,
        None,
        SNAPSHOT,
        _frame_binding(SNAPSHOT, "sha256:" + digest, 8),
        MediaTools(),
    )
    encodes: list[list[str]] = []

    class Recording(MediaTools):
        def run(self, command: list[str], *, timeout: float = 600) -> bytes:
            if command[-1].endswith("video.mp4"):
                encodes.append(command)
            return super().run(command, timeout=timeout)

    prepare_preview(source, tmp_path / "preview", Recording())
    (command,) = [c for c in encodes if "libx264" in c]
    assert command[command.index("-preset") + 1] == "veryfast"
    assert command[command.index("-threads") + 1] == "4"


@pytest.mark.slow
def test_ffmpeg_failure_removes_partial_recipe(tmp_path: Path) -> None:
    root = tmp_path / "Media"
    parent = root / "Research Clips" / CLIP_ID / "3"
    digest = _real_cut(
        parent / "placeholder", manifest_clock=None, committed_clock=None
    )
    (parent / "placeholder").rename(parent / digest)
    source = resolve_research_source(
        root,
        None,
        SNAPSHOT,
        _frame_binding(SNAPSHOT, "sha256:" + digest, 8),
        MediaTools(),
    )

    class FailSound(MediaTools):
        def run(self, command: list[str], *, timeout: float = 600) -> bytes:
            if command[-1].endswith("sound.wav"):
                Path(command[-1]).write_bytes(b"partial")
                raise MediaPreparationError("decode_or_tool_failure", "fixture")
            return super().run(command, timeout=timeout)

    output = tmp_path / "preview"
    with pytest.raises(MediaPreparationError):
        prepare_preview(source, output, FailSound())
    assert not output.exists()
    assert _sha(source.path) == source.content_hash


@pytest.mark.slow
def test_private_preview_worker_resolve_prepare_pin_and_release(tmp_path: Path) -> None:
    snapshot, reader = _case()
    root = tmp_path / "Media"
    materialized = materialize_research_still(snapshot, root, reader=reader)
    config = {
        "mediaRoot": str(root),
        "cacheRoot": str(tmp_path / "cache"),
        "protectedRoots": [str(root)],
    }
    argv = [sys.executable, "-m", "vera_timeline_agent.script_preview_worker"]

    def run(command: dict[str, object]) -> dict[str, object] | None:
        result = subprocess.run(
            argv,
            input=json.dumps({**config, **command}) + "\n",
            capture_output=True,
            text=True,
            timeout=30,
            check=True,
        )
        return json.loads(result.stdout)  # type: ignore[no-any-return]

    source = run(
        {
            "action": "resolve",
            "selection": {
                "kind": "still",
                "snapshot": snapshot,
                "item": reader.item,
                "manifest": reader.manifest,
            },
        }
    )
    assert source is not None
    assert source["path"] == str(materialized.original_path)
    assert run({"action": "lookup", "source": source}) is None
    prepared = run({"action": "prepare", "source": source})
    assert prepared is not None
    assert run({"action": "lookup", "source": source}) == prepared
    command = {**config, "action": "pin", "source": source, "name": "photo.webp"}
    with subprocess.Popen(
        argv,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    ) as child:
        assert child.stdin is not None and child.stdout is not None
        try:
            child.stdin.write(json.dumps(command) + "\n")
            child.stdin.flush()
            metadata = json.loads(child.stdout.readline())
            assert Path(metadata["path"]).is_file()
            assert child.poll() is None
        finally:
            child.stdin.close()
            assert child.wait(timeout=10) == 0
    assert materialized.original_path.is_file()
