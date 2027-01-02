"""Prepare and locate exact kept Research Music selections in project Media."""

from __future__ import annotations

import hashlib
import json
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any, BinaryIO
from uuid import NAMESPACE_URL, UUID, uuid5

from .build_jobs import BuildJobError, publish_immutable_output
from .build_stage_receipt import hash_file
from .media_preparation import MediaTools
from .music_input import (
    fills_research_range,
    inspect_music,
    music_event_id,
    research_music_cue,
    research_music_error,
)
from .prep_media_research import (
    DEFAULT_CATALOG_ORIGIN,
    DEFAULT_RESEARCH_ORIGIN,
    ResearchAcquisitionFailure,
    acquire_research_cut,
    prepare_logged_clip_audio,
)

_DEMUXERS = {
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/mp4": "mov",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/webm": "matroska",
}
_MAX_BYTES = 50 * 1024 * 1024
_MAX_DURATION_MS = 30 * 60_000
_SAMPLE_RATE = 48_000


def _sample_range(selection: dict[str, Any]) -> tuple[int, int]:
    start, end = selection["startMs"], selection["endMs"]
    if not 0 <= start < end <= _MAX_DURATION_MS:
        raise BuildJobError("Invalid saved Research Music range")
    return start * 48, end * 48


def _source_pin(
    project_id: str, selection: dict[str, Any], digest: str
) -> dict[str, Any]:
    identity = ":".join(
        UUID(value).hex
        for value in (
            project_id,
            selection["researchProjectId"],
            selection["sourceId"],
            selection["itemId"],
        )
    )
    revision = json.dumps(selection, sort_keys=True, separators=(",", ":"))
    return {
        "mediaReferenceId": str(
            uuid5(NAMESPACE_URL, f"vera:research-music:{identity}")
        ),
        "artifactId": str(
            uuid5(
                NAMESPACE_URL, f"vera:research-music-v1:{identity}:{revision}:{digest}"
            )
        ),
        "artifactVersion": 1,
        "contentHash": digest,
        "researchSelection": selection,
    }


def _artifact_path(root: Path, project_id: str, artifact_id: str) -> Path:
    if not root.is_absolute() or ".." in root.parts:
        raise BuildJobError("Research Music needs a local project Media directory")
    path = root / "Research Music" / str(UUID(project_id)) / f"{UUID(artifact_id)}.wav"
    if any(part.is_symlink() for part in (path, *path.parents)):
        raise BuildJobError("Research Music paths cannot use symlinks")
    return path


def prepare_selection(
    root: Path, request: dict[str, Any], stream: BinaryIO
) -> dict[str, Any]:
    project_id, selection = request["projectId"], request["selection"]
    start, end = _sample_range(selection)
    content = stream.read(_MAX_BYTES + 1)
    if (
        not content
        or len(content) > _MAX_BYTES
        or "sha256:" + hashlib.sha256(content).hexdigest() != selection["playbackHash"]
    ):
        raise BuildJobError("Research Music bytes differ from the kept original")
    with tempfile.TemporaryDirectory(prefix="vera-research-music-") as directory:
        source = Path(directory) / "input"
        wav = Path(directory).resolve() / "selection.wav"
        source.write_bytes(content)
        tools = MediaTools()
        tools.run(
            [
                tools.ffmpeg,
                "-v",
                "error",
                "-nostdin",
                "-xerror",
                "-protocol_whitelist",
                "file",
                "-f",
                _DEMUXERS[request["mimeType"]],
                "-i",
                str(source),
                "-map",
                "0:a:0",
                "-vn",
                "-sn",
                "-dn",
                "-af",
                f"aresample={_SAMPLE_RATE},atrim=start_sample={start}:end_sample={end}",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                "-fflags",
                "+bitexact",
                "-flags:a",
                "+bitexact",
                str(wav),
            ],
            timeout=90,
        )
        digest = "sha256:" + hash_file(wav)
        samples = inspect_music(wav, digest)
        if not fills_research_range(samples, selection):
            raise BuildJobError(
                "Kept Research Music cannot supply the exact saved range"
            )
        pin = _source_pin(project_id, selection, digest)
        path = _artifact_path(root, project_id, pin["artifactId"])
        publish_immutable_output(path, wav.read_bytes())
    return {"source": pin, "durationSamples": samples}


def _logged_clip_source_pin(
    project_id: str, evidence: dict[str, Any], digest: str
) -> dict[str, Any]:
    snapshot = evidence["snapshot"]
    identity = ":".join(
        UUID(value).hex
        for value in (project_id, snapshot["researchProjectId"], snapshot["clipId"])
    )
    revision = json.dumps(evidence, sort_keys=True, separators=(",", ":"))
    return {
        "mediaReferenceId": str(
            uuid5(NAMESPACE_URL, f"vera:research-clip-audio:{identity}")
        ),
        "artifactId": str(
            uuid5(
                NAMESPACE_URL,
                f"vera:research-clip-audio-v1:{identity}:{revision}:{digest}",
            )
        ),
        "artifactVersion": 1,
        "contentHash": digest,
        "researchClipAudio": evidence,
    }


def prepare_clip_audio(
    root: Path,
    export_root: Path,
    request: dict[str, Any],
    *,
    catalog_origin: str = DEFAULT_CATALOG_ORIGIN,
    research_origin: str = DEFAULT_RESEARCH_ORIGIN,
    bearer: str | Callable[[], str] | None = None,
) -> dict[str, Any]:
    """Prepare the exact authorized cut as an immutable project PCM artifact."""
    snapshot = request["pin"]
    cut = acquire_research_cut(
        snapshot,
        export_root,
        catalog_origin=catalog_origin,
        research_origin=research_origin,
        bearer=bearer,
    )
    if isinstance(cut, ResearchAcquisitionFailure):
        raise BuildJobError("Logged clip audio is unavailable")
    with tempfile.TemporaryDirectory(prefix="vera-research-clip-audio-") as directory:
        wav = Path(directory).resolve() / "selection.wav"
        evidence = prepare_logged_clip_audio(snapshot, cut, wav)
        digest = evidence.pop("contentHash")
        duration = evidence.pop("durationSamples")
        source = _logged_clip_source_pin(request["projectId"], evidence, digest)
        path = _artifact_path(root, request["projectId"], source["artifactId"])
        publish_immutable_output(path, wav.read_bytes())
    return {"source": source, "durationSamples": duration}


def locate_research_music(
    document: dict[str, Any], media_root: Path, paths: dict[str, Any]
) -> bool:
    """Find project-owned event locators for the existing PCM verifier."""
    found = False
    for ordinal, span in enumerate(document.get("rowAudioSpans", []), 1):
        source = span["source"]
        selection = source.get("researchSelection")
        clip = source.get("researchClipAudio")
        if selection is None and clip is None:
            continue
        found = True
        project_id = document["projectId"]
        if clip is not None:
            if (
                selection is not None
                or span.get("role") != "dialogue"
                or source
                != _logged_clip_source_pin(project_id, clip, source["contentHash"])
            ):
                raise BuildJobError(
                    "Saved logged clip audio provenance differs from its artifact"
                )
        elif source != _source_pin(project_id, selection, source["contentHash"]):
            raise BuildJobError(
                "Saved Research Music provenance does not match its project artifact"
            )
        path = _artifact_path(media_root, project_id, source["artifactId"])
        key = (
            f"event:{music_event_id(document['id'], span['id'], source['artifactId'])}"
        )
        if key in paths and paths[key] != str(path):
            raise BuildJobError(
                "Research Music locator differs from its project artifact"
            )
        if not path.is_file():
            if clip is not None:
                raise BuildJobError(
                    "Prepared logged clip audio is missing from this project's Media"
                )
            raise research_music_error(
                research_music_cue(span, ordinal),
                "Prepared Research Music is missing from this project's Media",
            )
        paths[key] = str(path)
    return found
