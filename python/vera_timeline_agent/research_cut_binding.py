"""Materialize a Research cut and bind the decoded, file-local frame interval."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
import uuid
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

from .build_stage_receipt import hash_file
from .media_preparation import MediaInspection, MediaTools, inspect_media, wire

Json = dict[str, Any]
_CLOCK_BOX_SIZE = 56
_TRANSCRIPT_CLOCK_UUID = bytes.fromhex("8a4266a98b524776bd451c894db33d53")
_AUDIO_OFFSET_UUID = bytes.fromhex("c30e9fa558be458a9873487a4c1824c6")


def cut_identity(snapshot: Json) -> Json:
    selection = snapshot["loggedSelection"]
    return {
        "schemaVersion": 1,
        "clipId": str(uuid.UUID(snapshot["clipId"])),
        "projectId": snapshot["researchProjectId"],
        "catalogVideoId": snapshot["catalogVideoId"],
        "sourceVideoId": snapshot["video"]["youtubeVideoId"],
        "selectionTrackId": selection["trackId"],
        "selectionTrackVersion": selection["transcriptVersion"],
        "exportStartMs": selection["exportStartMs"],
        "exportEndMs": selection["exportEndMs"],
    }


def read_cut_manifest(folder: Path, snapshot: Json) -> Json:
    return _read_manifest(folder, cut_identity(snapshot)["clipId"])


def _read_manifest(folder: Path, clip_id: str) -> Json:
    manifest = folder / f"{clip_id}.json"
    if not manifest.is_file():
        raise ValueError("Research cut manifest is missing")
    hash_file(manifest)
    record = json.loads(manifest.read_bytes())
    if not isinstance(record, dict):
        raise ValueError("Research cut manifest is not an object")
    return record


def revision_matches(record: Json, snapshot: Json) -> bool:
    version = snapshot.get("clipVersion")
    actual = record.get("clipVersion")
    return (
        type(version) is int
        and version > 0
        and type(actual) is int
        and actual == version
    )


def verify_cut(
    folder: Path, snapshot: Json, *, require_revision: bool = False
) -> tuple[Path, str]:
    """Verify the returned package against the frozen selection and actual bytes."""
    video, digest, _ = _verified_cut(
        folder, snapshot, require_revision=require_revision
    )
    return video, digest


def _verified_cut(
    folder: Path, snapshot: Json, *, require_revision: bool = False
) -> tuple[Path, str, Json]:
    expected = cut_identity(snapshot)
    clip_id = expected["clipId"]
    manifest = folder / f"{clip_id}.json"
    record = read_cut_manifest(folder, snapshot)
    if (require_revision or "clipVersion" in record) and not revision_matches(
        record, snapshot
    ):
        raise ValueError("Research cut does not match the frozen clip revision")
    if any(record.get(key) != value for key, value in expected.items()):
        raise ValueError(
            f"Research cut does not match the frozen clip selection: {folder}. "
            "Choose an export root containing the matching cut."
        )
    video_name = f"{clip_id}.mp4"
    video_hash = ""
    names: set[str] = set()
    for artifact in record["artifacts"]:
        name = artifact["name"]
        if (
            not isinstance(name, str)
            or name in names
            or (
                name != video_name
                and not re.fullmatch(
                    re.escape(clip_id) + r"\.[a-zA-Z0-9-]{2,35}\.srt", name
                )
            )
        ):
            raise ValueError("Unexpected Research cut artifact")
        names.add(name)
        path = folder / name
        digest = "sha256:" + hash_file(path)
        if (
            digest != f"sha256:{artifact['sha256']}"
            or path.stat().st_size != artifact["byteSize"]
        ):
            raise ValueError("Research cut artifact failed byte verification")
        if name == video_name:
            video_hash = digest
    if not video_hash or f"{clip_id}.en.srt" not in names:
        raise ValueError("Research cut is missing its video or English subtitle")
    if {item.name for item in folder.iterdir()} - {".DS_Store"} != names | {
        manifest.name
    }:
        raise ValueError("Unexpected files in Research cut package")
    return folder / video_name, video_hash, record


def _read_clock_tail(video: Path, initial: tuple[int, int, int, int, int]) -> bytes:
    """Read up to two fixed-size EOF boxes from the same regular file."""
    with os.fdopen(
        os.open(video, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb", buffering=0
    ) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or _file_identity(info) != initial:
            raise ValueError("Research cut changed during clock inspection")
        size = min(info.st_size, 2 * _CLOCK_BOX_SIZE)
        stream.seek(-size, os.SEEK_END)
        tail = stream.read(size)
        if (
            len(tail) != size
            or _file_identity(os.fstat(stream.fileno())) != initial
            or _file_identity(video.stat(follow_symlinks=False)) != initial
        ):
            raise ValueError("Research cut changed during clock inspection")
    return tail


def cut_commits_transcript_clock(video: Path) -> bool:
    """Recognize clock evidence at EOF, not its validity or digest."""
    initial = _file_identity(video.stat(follow_symlinks=False))
    tail = _read_clock_tail(video, initial)
    # The producer writes the transcript box last. A known offset box alone
    # is incomplete evidence, not a legacy cut. A damaged size/type header
    # must not turn a recognized clock UUID into a legacy fallback either.
    return len(tail) >= _CLOCK_BOX_SIZE and tail[
        -_CLOCK_BOX_SIZE + 8 : -_CLOCK_BOX_SIZE + 24
    ] in (
        _TRANSCRIPT_CLOCK_UUID,
        _AUDIO_OFFSET_UUID,
    )


def verified_transcript_clock(
    folder: Path, snapshot: Json, media: MediaInspection
) -> Json | None:
    """Accept optional timing only for the exact verified cut and cadence."""
    return verified_presentation_clock(folder, snapshot, media)[0]


def verified_presentation_clock(
    folder: Path, snapshot: Json, media: MediaInspection
) -> tuple[Json | None, Json | None]:
    """Read clock and signed offset from the same byte-verified cut.

    Legacy clocks remain usable for brackets, but an offset must commit the
    exact frozen clip revision as well as the clock and export window.
    """
    video_path = folder / f"{cut_identity(snapshot)['clipId']}.mp4"
    initial = _file_identity(video_path.stat(follow_symlinks=False))
    video, digest, record = _verified_cut(folder, snapshot)
    evidence = _verified_clock_evidence(
        video,
        digest,
        record,
        media,
        initial,
        verify_offset=revision_matches(record, snapshot),
    )
    return evidence if evidence else (None, None)


def _verified_clock_evidence(
    video: Path,
    digest: str,
    record: Json,
    media: MediaInspection,
    initial: tuple[int, int, int, int, int],
    *,
    verify_offset: bool = False,
) -> tuple[Json, Json | None] | None:
    clock = record.get("transcriptClock")
    if not isinstance(clock, dict) or set(clock) != {
        "schemaVersion",
        "transcriptVersionId",
        "trackId",
        "trackVersion",
        "mediaSha256",
        "trackContentSha256",
        "alignmentFingerprint",
        "alignmentAudioSha256",
        "firstFrame",
        "frameDuration",
        "frameCount",
    }:
        return None
    if (
        type(clock["schemaVersion"]) is not int
        or clock["schemaVersion"] != 1
        or digest != media.content_hash
        or clock["mediaSha256"] != digest.removeprefix("sha256:")
        or type(clock["frameCount"]) is not int
        or clock["frameCount"] != len(media.video_frames)
        or clock["frameCount"] < 2
        or clock["trackId"] != record["selectionTrackId"]
        or type(clock["trackVersion"]) is not int
        or clock["trackVersion"] != record["selectionTrackVersion"]
        or clock["transcriptVersionId"] != record.get("transcriptVersionId")
        or not isinstance(record.get("transcriptVersionId"), str)
        or not re.fullmatch(r"[a-f0-9-]{36}", record["transcriptVersionId"])
    ):
        return None
    for key, pattern in [
        ("trackContentSha256", r"[a-f0-9]{64}"),
        ("alignmentFingerprint", r"[a-f0-9]{64}"),
        ("alignmentAudioSha256", r"sha256:[a-f0-9]{64}"),
    ]:
        if not isinstance(clock[key], str) or not re.fullmatch(pattern, clock[key]):
            return None
    for key in ["firstFrame", "frameDuration"]:
        item = clock[key]
        if (
            not isinstance(item, dict)
            or set(item) != {"numerator", "denominator"}
            or any(
                type(value) is not int or abs(value) >= 2**53 for value in item.values()
            )
            or item["denominator"] <= 0
            or item["numerator"] < 0
        ):
            return None
    duration = clock["frameDuration"]
    if Fraction(duration["numerator"], duration["denominator"]) != 1 / media.rate:
        return None
    # The media commits the clock's digest without carrying transcript IDs.
    evidence = {key: value for key, value in clock.items() if key != "mediaSha256"}
    canonical = json.dumps(evidence, sort_keys=True, separators=(",", ":")).encode()
    expected = (
        _CLOCK_BOX_SIZE.to_bytes(4, "big")
        + b"uuid"
        + _TRANSCRIPT_CLOCK_UUID
        + hashlib.sha256(canonical).digest()
    )
    offset = record.get("audioStartOffset")
    offset_box = None
    if (
        verify_offset
        and isinstance(offset, dict)
        and set(offset) == {"numerator", "denominator"}
        and all(type(value) is int and abs(value) < 2**53 for value in offset.values())
        and offset["denominator"] > 0
    ):
        claims = {
            "audioStartOffset": offset,
            "clipId": record["clipId"],
            "clipVersion": record["clipVersion"],
            "exportEndMs": record["exportEndMs"],
            "exportStartMs": record["exportStartMs"],
            "projectId": record["projectId"],
            "transcriptClockSha256": hashlib.sha256(canonical).hexdigest(),
        }
        offset_box = (
            (56).to_bytes(4, "big")
            + b"uuid"
            + bytes.fromhex("c30e9fa558be458a9873487a4c1824c6")
            + hashlib.sha256(
                json.dumps(claims, sort_keys=True, separators=(",", ":")).encode()
            ).digest()
        )
    try:
        tail = _read_clock_tail(video, initial)
        if not tail.endswith(expected):
            return None
    except (OSError, ValueError):
        return None
    return clock, offset if offset_box and tail == offset_box + expected else None


def _file_identity(info: os.stat_result) -> tuple[int, int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def copy_cut(
    folder: Path,
    snapshot: Json,
    clip_directory: Path,
    *,
    require_revision: bool = False,
) -> Path:
    """Copy then reverify before publishing, leaving the Research package untouched."""
    _, digest = verify_cut(folder, snapshot, require_revision=require_revision)
    artifact_id = digest.removeprefix("sha256:")
    destination = clip_directory / artifact_id
    if any(part.is_symlink() for part in (destination, *destination.parents)):
        raise ValueError("Research media destination cannot use symbolic links")
    if destination.exists():
        _, existing_hash = verify_cut(
            destination, snapshot, require_revision=require_revision
        )
        if existing_hash != digest:
            raise ValueError("Project media already contains a different Research cut")
        return destination
    clip_directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".copy-", dir=clip_directory) as attempt:
        stage = Path(attempt) / "cut"
        shutil.copytree(
            folder, stage, symlinks=True, ignore=shutil.ignore_patterns(".DS_Store")
        )
        if verify_cut(stage, snapshot, require_revision=require_revision)[1] != digest:
            raise ValueError("Research cut changed during copy")
        stage.rename(destination)
    return destination


def research_clip_folder(media: Path, snapshot: Json) -> Path:
    clip_id = str(uuid.UUID(snapshot["clipId"]))
    version = snapshot["clipVersion"]
    if type(version) is not int or version < 1:
        raise ValueError("Invalid Research revision")
    path = media / "Research Clips" / clip_id / str(version)
    if (
        not path.is_absolute()
        or ".." in path.parts
        or any(part.is_symlink() for part in (path, *path.parents))
    ):
        raise ValueError("Research cache path must be local and cannot use symlinks")
    return path


def find_cached_research_cut(directory: Path, snapshot: Json) -> Path | None:
    if not directory.exists():
        return None
    candidates = sorted(
        path for path in directory.iterdir() if not path.name.startswith(".")
    )
    if not candidates:
        return None
    if len(candidates) != 1:
        raise ValueError("Several copies claim the same Research clip revision")
    cut = candidates[0]
    _, digest = verify_cut(cut, snapshot)
    if cut.name != digest.removeprefix("sha256:"):
        raise ValueError("Project Research copy has a different content identity")
    return cut


def read_cached_cut_clock(root: Path, identity: Json, tools: MediaTools) -> Json:
    """Read an exact project-local revision, independent of occurrence claims."""
    tools.check_cancel()
    clip_id = identity.get("clipId")
    project_id = identity.get("researchProjectId")
    version = identity.get("clipVersion")
    if (
        not isinstance(clip_id, str)
        or str(uuid.UUID(clip_id)) != clip_id
        or not isinstance(project_id, str)
        or not project_id
        or type(version) is not int
        or not 0 < version < 2**53
    ):
        raise ValueError("Invalid Research cut identity")
    directory = research_clip_folder(root, identity)
    candidates = sorted(
        path for path in directory.iterdir() if not path.name.startswith(".")
    )
    if not candidates:
        raise FileNotFoundError("Verified project cut is missing")
    if len(candidates) != 1:
        raise ValueError("Several copies claim the same Research clip revision")
    cut = candidates[0]
    if (
        cut.is_symlink()
        or not cut.is_dir()
        or not re.fullmatch(r"[a-f0-9]{64}", cut.name)
    ):
        raise ValueError("Invalid Research cache content identity")
    record = _read_manifest(cut, clip_id)
    if (
        record.get("clipId") != clip_id
        or record.get("projectId") != project_id
        or not revision_matches(record, identity)
        or type(record.get("schemaVersion")) is not int
        or record["schemaVersion"] != 1
        or any(
            not isinstance(record.get(key), str) or not record[key]
            for key in ("catalogVideoId", "sourceVideoId", "selectionTrackId")
        )
        or any(
            type(record.get(key)) is not int or not 0 <= record[key] < 2**53
            for key in ("selectionTrackVersion", "exportStartMs", "exportEndMs")
        )
        or record["selectionTrackVersion"] < 1
        or record["exportStartMs"] >= record["exportEndMs"]
    ):
        raise ValueError("Research manifest does not match exact cut identity")
    pin = {
        "clipId": clip_id,
        "researchProjectId": project_id,
        "clipVersion": version,
        "catalogVideoId": record["catalogVideoId"],
        "video": {"youtubeVideoId": record["sourceVideoId"]},
        "loggedSelection": {
            "trackId": record["selectionTrackId"],
            "transcriptVersion": record["selectionTrackVersion"],
            "exportStartMs": record["exportStartMs"],
            "exportEndMs": record["exportEndMs"],
        },
    }
    initial = _file_identity((cut / f"{clip_id}.mp4").stat(follow_symlinks=False))
    video, digest, verified = _verified_cut(cut, pin, require_revision=True)
    if verified != record or cut.name != digest.removeprefix("sha256:"):
        raise ValueError("Research cut content identity changed")
    tools.check_cancel()
    media = inspect_media(
        video, video_stream_index=0, audio_stream_index=1, tools=tools
    )
    tools.check_cancel()
    _, final_digest, final_record = _verified_cut(cut, pin, require_revision=True)
    if (
        final_record != record
        or final_digest != digest
        or media.content_hash != digest
        or _file_identity(video.stat(follow_symlinks=False)) != initial
    ):
        raise ValueError("Research cut changed during inspection")
    evidence = _verified_clock_evidence(
        video, digest, record, media, initial, verify_offset=True
    )
    tools.check_cancel()
    clock, offset = evidence if evidence else (None, None)
    return {
        "pin": pin,
        "binding": _frame_binding(pin, digest, len(media.video_frames)),
        "transcriptClock": clock,
        "audioStartOffset": offset,
    }


def _frame_binding(snapshot: Json, digest: str, frame_count: int) -> Json:
    return {
        "clipId": snapshot["clipId"],
        "clipVersion": snapshot["clipVersion"],
        "mediaReferenceId": str(
            uuid.uuid5(
                uuid.UUID(snapshot["clipId"]), f"{snapshot['clipVersion']}:{digest}"
            )
        ),
        "loggedStartFrame": 0,
        "loggedEndFrame": frame_count,
    }


def inspect_verified_cut(
    folder: Path, snapshot: Json, tools: MediaTools, *, require_revision: bool = False
) -> tuple[Path, MediaInspection]:
    """Read the pinned package and qualify its exact decoded source clock."""
    video, digest = verify_cut(folder, snapshot, require_revision=require_revision)
    # Research writes video first, followed by audio when present. Probe the
    # exact cut separately so the qualified media inspector remains unchanged.
    # Only a well-formed stream inventory with no audio permits silent footage.
    probe = json.loads(
        tools.run(
            [
                tools.ffprobe,
                "-v",
                "error",
                "-show_entries",
                "stream=index,codec_type",
                "-of",
                "json",
                str(video),
            ]
        )
    )
    streams = probe["streams"]
    if (
        not isinstance(streams, list)
        or not streams
        or any(
            not isinstance(stream, dict)
            or type(stream.get("index")) is not int
            or not isinstance(stream.get("codec_type"), str)
            for stream in streams
        )
    ):
        raise ValueError("Invalid Research stream inventory")
    if not any(
        stream["index"] == 0 and stream["codec_type"] == "video" for stream in streams
    ):
        raise ValueError("Research cut has no primary video stream")
    audio = [stream["index"] for stream in streams if stream["codec_type"] == "audio"]
    if audio not in ([], [1]):
        raise ValueError("Unexpected Research audio stream inventory")
    media = inspect_media(
        video,
        video_stream_index=0,
        audio_stream_index=1 if audio else None,
        tools=tools,
    )
    if media.content_hash != digest:
        raise ValueError("Research cut changed during inspection")
    return video, media


def bind_research_cut(
    row: Json, folder: Path, tools: MediaTools, *, require_revision: bool = False
) -> tuple[Path, MediaInspection, Json]:
    """Bind a standalone occurrence; logged milliseconds never enter frame math."""
    snapshot = row["researchClip"]
    video, media = inspect_verified_cut(
        folder, snapshot, tools, require_revision=require_revision
    )
    digest = media.content_hash
    frame_count = len(media.video_frames)
    binding = _frame_binding(snapshot, digest, frame_count)
    media_id = binding["mediaReferenceId"]
    prior = row.get("frameBinding")
    if prior is not None and prior != binding:
        raise ValueError(
            "Existing Research frame binding does not match the verified cut"
        )
    timing = row["visualOnlyTiming"]
    selected = timing.get("selectedSourceRange")
    if selected is None and prior is None:
        selected = {"startFrame": 0, "durationFrames": frame_count}
    if selected is None:
        raise ValueError("Existing Research binding has no selected range")
    start = selected["startFrame"]
    end = start + selected["durationFrames"]
    if not 0 <= start < end <= frame_count:
        raise ValueError("Research selection lies outside the verified cut")
    row["frameBinding"] = binding
    row["payload"].update(
        pictureKind="clip",
        source={"kind": "media_reference", "mediaReferenceId": media_id},
    )
    # A system-frozen placeholder hold is superseded by the verified clip range.
    # Keep existing explicitly authored overrides and the selected trim unchanged.
    if timing.get("systemPreservedDefaultHold") is True:
        timing.pop("systemPreservedDefaultHold")
        timing.pop("durationOverrideMs", None)
    timing["selectedSourceRange"] = selected
    audio = media.audio
    audio_mappings = []
    if audio is not None:
        assert media.audio_origin is not None
        audio_mappings.append(
            {
                "streamIndex": audio["index"],
                "sampleRate": int(audio["sample_rate"]),
                "audioHash": media.audio_hash,
                "probeHash": media.probe_hash,
                "packagePtsOrigin": wire(media.audio_origin),
                "loggedTimeAtPackageOrigin": wire(
                    media.audio_origin - media.pts_origin
                ),
            }
        )
    # The logical clock is the cut file, not the original YouTube video.
    descriptor = {
        "payloadId": row["payload"]["payloadId"],
        "owner": {"kind": "visual_only_block", "blockId": row["id"]},
        "mediaReferenceId": media_id,
        "sourceSnapshot": {
            "system": "research",
            "snapshotId": snapshot["clipId"],
            "version": snapshot["clipVersion"],
            "packageId": media_id,
            "contentHash": digest,
            "probeHash": media.probe_hash,
        },
        "logicalSourceBounds": {
            "startFrame": 0,
            "endFrame": frame_count,
            "frameRate": wire(media.rate),
        },
        "sourceFrameMap": {
            "packageFrameZeroLogicalFrame": 0,
            "packageVideoPtsOrigin": wire(media.pts_origin),
            "loggedTimeAtPackageFrameZero": wire(Fraction(0)),
            "decodedPackageFrameRate": wire(media.rate),
            "decodedPackageFrameCount": frame_count,
            "packageVideoTimeBase": wire(media.time_base),
            "sourceAudioStreamMappings": audio_mappings,
            "descriptorHash": media.probe_hash,
            "probeHash": media.probe_hash,
        },
        "occurrenceSourceInFrame": start,
        "selectedSourceRange": {"startFrame": start, "endFrame": end},
        "preparedMediaRequirementKey": None,
    }
    return video, media, descriptor


@dataclass(frozen=True)
class CutGeometry:
    """Playback geometry that full inspection proved for one exact package."""

    content_hash: str
    manifest_hash: str
    frame_count: int
    rate: Fraction
    pts_origin: Fraction
    audio_origin: Fraction | None
    sample_rate: int | None
    # Every decoded audio timestamp is an exact sample number.
    seekable: bool


def cut_manifest_hash(folder: Path, snapshot: Json) -> str:
    manifest = folder / f"{cut_identity(snapshot)['clipId']}.json"
    if not manifest.is_file():
        raise ValueError("Research cut manifest is missing")
    return "sha256:" + hash_file(manifest)


def cut_geometry(media: MediaInspection, manifest_hash: str) -> CutGeometry:
    sample_rate = int(media.audio["sample_rate"]) if media.audio is not None else None
    return CutGeometry(
        media.content_hash,
        manifest_hash,
        len(media.video_frames),
        media.rate,
        media.pts_origin,
        media.audio_origin,
        sample_rate,
        media.audio is not None and media.audio.get("time_base") == f"1/{sample_rate}",
    )


def geometry_receipt(geometry: CutGeometry) -> Json:
    return {
        "contentHash": geometry.content_hash,
        "manifestHash": geometry.manifest_hash,
        "frameCount": geometry.frame_count,
        "rate": wire(geometry.rate),
        "ptsOrigin": wire(geometry.pts_origin),
        "audioOrigin": wire(geometry.audio_origin)
        if geometry.audio_origin is not None
        else None,
        "sampleRate": geometry.sample_rate,
        "seekable": geometry.seekable,
    }


def reuse_geometry(
    folder: Path, snapshot: Json, receipt: Json, *, require_revision: bool = False
) -> tuple[Path, CutGeometry, Json] | None:
    """Reuse decoded geometry only for the very bytes and manifest it described.

    The package is verified in full again. None means it now holds different
    verified content, so only a fresh inspection can describe it.
    """
    video, digest = verify_cut(folder, snapshot, require_revision=require_revision)
    if (
        digest != receipt["contentHash"]
        or cut_manifest_hash(folder, snapshot) != receipt["manifestHash"]
    ):
        return None

    def rational(name: str) -> Fraction:
        return Fraction(receipt[name]["numerator"], receipt[name]["denominator"])

    geometry = CutGeometry(
        digest,
        receipt["manifestHash"],
        receipt["frameCount"],
        rational("rate"),
        rational("ptsOrigin"),
        rational("audioOrigin") if receipt["audioOrigin"] is not None else None,
        receipt["sampleRate"],
        receipt["seekable"] is True,
    )
    return video, geometry, _frame_binding(snapshot, digest, geometry.frame_count)


def bind_narrated_research_cut(
    payload: Json, owner: Json, folder: Path, tools: MediaTools
) -> tuple[Path, MediaInspection, Json]:
    """Verify a bound primary occurrence without editing the authored payload."""
    binding = payload.get("frameBinding")
    selection = payload.get("selectedSourceRange")
    if binding is None or selection is None:
        raise ValueError("Narrated Research clip needs a verified binding and range")
    usage = payload.get("sourceUsage")
    out_pin = selection["startFrame"] == binding["loggedStartFrame"] and usage == {
        "sourceOutFrame": selection["startFrame"] + selection["durationFrames"]
    }
    if payload.get("source") != {
        "kind": "media_reference",
        "mediaReferenceId": binding["mediaReferenceId"],
    } or not (usage == {"sourceInFrame": selection["startFrame"]} or out_pin):
        raise ValueError(
            "Narrated Research source differs from its saved range or binding"
        )
    row = {
        "id": owner["slotId"],
        "researchClip": payload["researchClip"],
        "frameBinding": binding,
        "payload": {"payloadId": payload["payloadId"]},
        "visualOnlyTiming": {"selectedSourceRange": selection},
    }
    video, media, descriptor = bind_research_cut(row, folder, tools)
    descriptor["owner"] = owner
    return video, media, descriptor
