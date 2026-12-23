"""Whole-source preview recipes. Only trusted, currently authorized saved sources.

This module does not authorize a browser, fetch media, or publish a cache entry.
The host must authorize the saved occurrence before resolution and delivery.
Each preparation reads a private hash-checked copy, never modifies originals.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import tempfile
import wave
from collections.abc import Iterator, Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

from PIL import Image, ImageOps

from .local_media_import import (
    Authorize,
    FFmpegDecoder,
    _identity,
    _open_root,
    _source_fd,
    reverify_materialized_source,
)
from .local_media_import_model import LocalImportApproval
from .media_preparation import (
    MediaInspection,
    MediaTools,
    inspect_media,
    verify_video_cadence,
)
from .prep_media_research_still import (
    _validate_snapshot,
    _verify_image,
    _verify_item,
    _verify_manifest,
)
from .research_authoring_media import select_cut_source
from .research_cut_binding import (
    Json,
    _frame_binding,
    cut_manifest_hash,
    inspect_verified_cut,
)

PREVIEW_RECIPE = "script-preview-v1"
SOUND_RATE = 48_000


@dataclass(frozen=True)
class PreviewClock:
    frame_count: int
    rate: Fraction
    video_origin: Fraction
    audio_origin: Fraction | None
    video_index: int
    audio_index: int | None

    def __post_init__(self) -> None:
        if (
            type(self.frame_count) is not int
            or self.frame_count <= 0
            or self.rate <= 0
            or self.video_origin < 0
            or type(self.video_index) is not int
            or self.video_index < 0
            or (self.audio_index is None) != (self.audio_origin is None)
            or (
                self.audio_index is not None
                and (
                    type(self.audio_index) is not int
                    or self.audio_index < 0
                    or self.audio_index == self.video_index
                )
            )
        ):
            raise ValueError("Invalid verified source clock")

    @property
    def samples(self) -> int:
        return math.ceil(self.frame_count * SOUND_RATE / self.rate)

    @property
    def gop(self) -> int:
        return max(1, math.floor(self.rate / 2 + Fraction(1, 2)))

    def start_seconds(self, source_in: int) -> Fraction:
        if type(source_in) is not int or not 0 <= source_in < self.frame_count:
            raise ValueError("Preview in-point outside verified clock")
        return source_in / self.rate


@dataclass(frozen=True)
class PreviewSource:
    path: Path
    content_hash: str
    size_bytes: int
    kind: Literal["clip", "photo"]
    width: int
    height: int
    clock: PreviewClock | None = None

    def __post_init__(self) -> None:
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", self.content_hash):
            raise ValueError("Invalid verified source hash")
        if (
            not self.path.is_absolute()
            or type(self.size_bytes) is not int
            or self.size_bytes <= 0
            or type(self.width) is not int
            or type(self.height) is not int
            or min(self.width, self.height) <= 0
            or self.kind not in ("clip", "photo")
            or (self.kind == "clip") != (self.clock is not None)
        ):
            raise ValueError("Invalid verified source geometry")

    @property
    def key(self) -> str:
        wire = json.dumps(
            [self.content_hash, PREVIEW_RECIPE, self.kind], separators=(",", ":")
        )
        return hashlib.sha256(wire.encode()).hexdigest()


@contextmanager
def _verified_copy(
    path: Path, digest: str, size: int, tools: MediaTools
) -> Iterator[Path]:
    """Open without following symlinks; hash the exact bytes fed to decoders."""
    with ExitStack() as stack:
        root, _ = _open_root(path.parent, stack)
        fd = _source_fd(root, (path.name,), stack)
        identity = _identity(fd)
        if identity[2] != size:
            raise ValueError("Preview source size changed")
        stage = Path(
            stack.enter_context(
                tempfile.TemporaryDirectory(prefix="vera-script-preview-")
            )
        )
        target = stage / ("source" + path.suffix.lower())
        sha = hashlib.sha256()
        with target.open("xb") as out:
            pos = 0
            while pos < size:
                tools.check_cancel()
                chunk = os.pread(fd, min(1024 * 1024, size - pos), pos)
                if not chunk:
                    raise ValueError("Preview source ended early")
                sha.update(chunk)
                out.write(chunk)
                pos += len(chunk)
        if (
            _identity(fd) != identity
            or "sha256:" + sha.hexdigest() != digest
            or os.pread(fd, 1, size)
        ):
            raise ValueError("Preview source bytes changed")
        tools.check_cancel()
        yield target
        # Detect replacement or mutation during decode/encode, too. The host
        # must still reauthorize and verify the source before delivery.
        current_root, _ = _open_root(path.parent, stack)
        current_fd = _source_fd(current_root, (path.name,), stack)
        if _identity(fd) != identity or _identity(current_fd) != identity:
            raise ValueError("Preview source changed during preparation")
        tools.check_cancel()


def _clip_source(path: Path, media: MediaInspection, size: int) -> PreviewSource:
    return PreviewSource(
        path,
        media.content_hash,
        size,
        "clip",
        media.video["width"],
        media.video["height"],
        PreviewClock(
            len(media.video_frames),
            media.rate,
            media.pts_origin,
            media.audio_origin,
            media.video["index"],
            media.audio["index"] if media.audio is not None else None,
        ),
    )


def resolve_research_source(
    root: Path, export_root: Path | None, pin: Json, binding: Json, tools: MediaTools
) -> PreviewSource:
    """Read-only resolution of the saved cut, not the unbound Library selection."""
    folder, revision = select_cut_source(root, export_root, pin)
    manifest = cut_manifest_hash(folder, pin)
    path, media = inspect_verified_cut(folder, pin, tools, require_revision=revision)
    if binding != _frame_binding(pin, media.content_hash, len(media.video_frames)):
        raise ValueError("Saved binding differs from verified cut")
    if cut_manifest_hash(folder, pin) != manifest:
        raise ValueError("Research manifest changed during verification")
    result = _clip_source(path, media, path.stat().st_size)
    # Ensure the original is an ordinary descriptor-held file with these bytes.
    with _verified_copy(path, result.content_hash, result.size_bytes, tools):
        pass
    return result


def resolve_kept_still_source(
    media_root: Path,
    snapshot: Mapping[str, Any],
    item: Mapping[str, Any],
    manifest: Mapping[str, Any],
    tools: MediaTools,
) -> PreviewSource:
    """The caller supplies a fresh authorized catalog item/manifest, never a URL."""
    frozen = _validate_snapshot(snapshot)
    _verify_item(frozen, item)
    original = _verify_manifest(frozen, manifest)
    suffix = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[
        original["mimeType"]
    ]
    path = (
        media_root
        / "Research Stills"
        / frozen["researchProjectId"]
        / frozen["itemId"]
        / ("original-" + original["sha256"] + suffix)
    )
    digest = "sha256:" + original["sha256"]
    size = original["byteCount"]
    with _verified_copy(path, digest, size, tools) as staged:
        _verify_image(staged.read_bytes(), original)
        with Image.open(staged) as image:
            image.load()
    return PreviewSource(
        path, digest, size, "photo", original["width"], original["height"]
    )


def resolve_local_source(
    approval: LocalImportApproval,
    *,
    state_root: Path,
    project_id: str,
    media_reference_id: str,
    tools: MediaTools,
    authorize: Authorize,
) -> PreviewSource:
    """Use a trusted registry approval and the existing private import receipt.

    The IDs are from the currently authorized saved document. The approval must
    be server-owned, not reconstructed from a browser-provided filesystem path.
    """
    if (approval.project_id, approval.media_reference_id) != (
        project_id,
        media_reference_id,
    ):
        raise ValueError("Saved local reference differs from approved import")
    tools.check_cancel()
    result = reverify_materialized_source(
        approval,
        state_root=state_root,
        authorize=authorize,
        decoder=FFmpegDecoder(ffmpeg=tools.ffmpeg, ffprobe=tools.ffprobe),
    )
    path = approval.project_root / result.project_relative_locator
    with _verified_copy(path, result.content_hash, result.size_bytes, tools) as staged:
        if result.kind == "image":
            return PreviewSource(
                path,
                result.content_hash,
                result.size_bytes,
                "photo",
                result.width,
                result.height,
            )
        streams = json.loads(
            tools.run(
                [
                    tools.ffprobe,
                    "-v",
                    "error",
                    "-show_streams",
                    "-of",
                    "json",
                    str(staged),
                ]
            )
        )["streams"]
        video = [s["index"] for s in streams if s["codec_type"] == "video"]
        audio = [s["index"] for s in streams if s["codec_type"] == "audio"]
        if len(video) != 1 or len(audio) > 1:
            raise ValueError("Ambiguous preview streams")
        media = inspect_media(
            staged,
            video_stream_index=video[0],
            audio_stream_index=audio[0] if audio else None,
            tools=tools,
        )
        if (
            media.content_hash != result.content_hash
            or len(media.video_frames) != result.decoded_frame_count
        ):
            raise ValueError("Local clip differs from verified import")
        return _clip_source(path, media, result.size_bytes)


def _video_size(source: PreviewSource) -> tuple[int, int]:
    width = min(960, source.width)
    width -= width % 2
    height = max(2, round(Fraction(source.height * width, source.width) / 2) * 2)
    if width < 2:
        raise ValueError("Unsupported preview width")
    return width, height


def _encode_clip(
    source: PreviewSource, staged: Path, output: Path, tools: MediaTools
) -> tuple[Path, ...]:
    clock = source.clock
    assert clock is not None
    width, height = _video_size(source)
    video = output / "video.mp4"
    base = [tools.ffmpeg, "-v", "error", "-nostdin", "-n", "-i", str(staged)]
    tools.run(
        [
            *base,
            "-map",
            f"0:{clock.video_index}",
            "-an",
            "-vf",
            f"scale={width}:{height},setsar=1,setpts=PTS-STARTPTS",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-threads",
            "1",
            "-bf",
            "0",
            "-g",
            str(clock.gop),
            "-keyint_min",
            str(clock.gop),
            "-sc_threshold",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-fps_mode",
            "passthrough",
            "-movflags",
            "+faststart",
            str(video),
        ]
    )
    probe = json.loads(
        tools.run(
            [
                tools.ffprobe,
                "-v",
                "error",
                "-show_streams",
                "-show_frames",
                "-show_entries",
                "stream:frame=pts,duration,pkt_duration,key_frame,interlaced_frame,width,height",
                "-of",
                "json",
                str(video),
            ]
        )
    )
    if len(probe["streams"]) != 1:
        raise ValueError("Unexpected preview streams")
    stream = probe["streams"][0]
    frames = probe["frames"]
    if (
        stream["codec_name"] != "h264"
        or stream["has_b_frames"] != 0
        or (stream["width"], stream["height"]) != (width, height)
        or len(frames) != clock.frame_count
        or Fraction(stream["avg_frame_rate"]) != clock.rate
        or verify_video_cadence(frames, clock.rate, Fraction(stream["time_base"])) != 0
        or any((f["width"], f["height"]) != (width, height) for f in frames)
        or [i for i, f in enumerate(frames) if f["key_frame"]]
        != list(range(0, clock.frame_count, clock.gop))
    ):
        raise ValueError("Encoded preview differs from verified video clock")
    if clock.audio_index is None:
        return (video,)
    assert clock.audio_origin is not None
    offset = clock.audio_origin - clock.video_origin
    sound = output / "sound.wav"
    tools.run(
        [
            *base,
            "-map",
            f"0:{clock.audio_index}",
            "-vn",
            "-af",
            (
                f"asetpts=PTS-STARTPTS+({offset.numerator}/{offset.denominator})/TB,"
                f"aresample={SOUND_RATE}:async=1:first_pts=0,"
                f"apad=whole_len={clock.samples},atrim=end_sample={clock.samples},"
                "asetpts=PTS-STARTPTS"
            ),
            "-c:a",
            "pcm_s16le",
            "-ar",
            str(SOUND_RATE),
            str(sound),
        ]
    )
    with wave.open(str(sound), "rb") as wav:
        if (
            wav.getframerate() != SOUND_RATE
            or wav.getnframes() != clock.samples
            or wav.getsampwidth() != 2
            or wav.getnchannels() not in (1, 2)
        ):
            raise ValueError("Encoded preview differs from verified sound clock")
        remaining = clock.samples
        while remaining:
            tools.check_cancel()
            count = min(remaining, SOUND_RATE)
            if len(wav.readframes(count)) != count * wav.getnchannels() * 2:
                raise ValueError("Encoded preview sound ended early")
            remaining -= count
    return video, sound


def _encode_photo(staged: Path, output: Path, tools: MediaTools) -> tuple[Path, ...]:
    photo = output / "photo.webp"
    with Image.open(staged, formats=["JPEG", "PNG", "WEBP"]) as image:
        if getattr(image, "n_frames", 1) != 1:
            raise ValueError("Animated still is not a preview photo")
        oriented = ImageOps.exif_transpose(image)
        width, height = oriented.size
        if width > 1920:
            oriented = oriented.resize(
                (1920, max(1, round(Fraction(height * 1920, width)))),
                Image.Resampling.LANCZOS,
            )
        alpha = oriented.mode in ("RGBA", "LA") or "transparency" in oriented.info
        converted = oriented.convert("RGBA" if alpha else "RGB")
        tools.check_cancel()
        converted.save(photo, format="WEBP", quality=82, lossless=alpha)
        with Image.open(photo) as verified:
            verified.load()
            if verified.size != converted.size:
                raise ValueError("Encoded photo dimensions differ")
    return (photo,)


def prepare_preview(
    source: PreviewSource, staging_dir: Path, tools: MediaTools
) -> tuple[Path, ...]:
    """Create a complete recipe in a new caller-owned private staging directory.

    Cache admission/publication is a separate operation. On failure or cancel,
    remove only files produced in this new directory, never original media.
    """
    staging_dir.mkdir(mode=0o700)
    try:
        with _verified_copy(
            source.path, source.content_hash, source.size_bytes, tools
        ) as staged:
            if source.kind == "clip":
                result = _encode_clip(source, staged, staging_dir, tools)
            else:
                result = _encode_photo(staged, staging_dir, tools)
            tools.check_cancel()
        return result
    except BaseException:
        for name in ("video.mp4", "sound.wav", "photo.webp"):
            (staging_dir / name).unlink(missing_ok=True)
        staging_dir.rmdir()
        raise
