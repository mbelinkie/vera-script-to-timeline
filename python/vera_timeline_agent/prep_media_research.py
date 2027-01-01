"""Acquire one logged clip through the authenticated local Research agent."""

from __future__ import annotations

import ipaddress
import json
import math
import os
import re
import stat
import tempfile
import uuid
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from fractions import Fraction
from http.client import HTTPException
from pathlib import Path
from time import monotonic, sleep
from typing import Any, cast
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

DEFAULT_RESEARCH_ORIGIN = "http://127.0.0.1:43110"
DEFAULT_CATALOG_ORIGIN = "http://127.0.0.1:43111"
REQUEST_TIMEOUT_SECONDS = 35 * 60
MAX_RESPONSE_BYTES = 256 * 1024
DEFAULT_CUT_RETRY_SECONDS = 30
# Allow two normal Retry-After waits plus time for the catalog rechecks.
MAX_CUT_RETRY_WAIT_SECONDS = 75

Json = dict[str, Any]


class ResearchCutError(ValueError):
    """A Research transport, authorization, or response-integrity refusal."""


class ResearchCutAuthorizationError(ResearchCutError):
    """Current Research authorization was refused."""


class ResearchCutBusyError(ResearchCutError):
    """Research could not start the cut within the retry budget."""


@dataclass(frozen=True)
class ResearchAcquisitionFailure:
    """The one recoverable Research result: yt-dlp could not acquire this source."""

    clip_id: str
    message: str


@dataclass(frozen=True)
class _FrozenClip:
    clip_id: str
    project_id: str
    catalog_video_id: str
    video_id: str
    clip_version: int
    track_id: str
    transcript_version: int
    export_start_ms: int
    export_end_ms: int


@dataclass(frozen=True)
class _Response:
    status: int
    body: bytes
    oversized: bool
    retry_after: str | None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _built_research_clips(document: dict[str, Any]) -> Iterator[dict[str, Any] | None]:
    """Clips a build would show. Waiting and stashed visuals are not built."""
    for row in document["activeDraft"]["blocks"]:
        if row["type"] == "visual_only":
            for visual in (row, *row.get("additionalVisuals", [])):
                yield visual.get("researchClip")
        elif row["type"] == "narration" and row["state"] == "active":
            yield (row.get("attachedFootage") or {}).get("clip", {}).get("researchClip")
            slots = (row.get("primaryVisualSequence") or {}).get("slots", [])
            for owner in (*slots, *row.get("overlayEvents", [])):
                yield owner.get("payload", {}).get("researchClip")


def refuse_plain_research_clips(document: dict[str, Any]) -> None:
    """Stop before any download or narration; the wording matches the compiler's."""
    for clip in _built_research_clips(document):
        if not clip or clip.get("transcriptEvidence") != "none":
            continue
        source = clip["source"]
        title = clip.get("title") or source.get("title") or "Untitled clip"
        reason = (
            "Its original is a file on someone's Mac, and builds can't use those "
            "files yet."
            if "localFile" in source
            else "It was placed without a transcript, and builds can't use clips like "
            "that yet."
        )
        raise ValueError(
            f'RESEARCH_MEDIA_UNRESOLVED: The clip "{title}" can\'t be built yet. '
            f"{reason} Move it to the Stash to build the rest of the script."
        )


def acquire_research_cut(
    snapshot: Mapping[str, Any],
    research_export_root: Path,
    *,
    research_origin: str = DEFAULT_RESEARCH_ORIGIN,
    catalog_origin: str = DEFAULT_CATALOG_ORIGIN,
    bearer: str | Callable[[], str] | None = None,
) -> Path | ResearchAcquisitionFailure:
    """Return the authorized package path for one frozen logged clip.

    Every reuse requires current catalog authorization and producer revision
    evidence. Missing packages are cut into a distinct immutable directory,
    and the catalog and package are rechecked after the request.
    """
    from .research_cut_binding import read_cut_manifest, revision_matches, verify_cut

    clip = _frozen_clip(snapshot)
    pin = dict(snapshot)
    root = _export_root(research_export_root)
    package = root / f"{clip.clip_id}-v{clip.clip_version}"

    research_base = _loopback_origin(research_origin, "Research origin")
    catalog_base = _loopback_origin(catalog_origin, "catalog origin")

    def token() -> str:
        return _bearer_token(bearer() if callable(bearer) else bearer)

    opener = build_opener(ProxyHandler({}), _NoRedirect())
    catalog_path = (
        f"/api/projects/{quote(clip.project_id, safe='')}/clips/"
        f"{quote(clip.clip_id, safe='')}"
    )
    _assert_current_catalog(opener, catalog_base, catalog_path, token(), clip)

    if _existing_package(package, root):
        verify_cut(package, pin, require_revision=True)
        return package
    legacy = root / clip.clip_id
    if _existing_package(legacy, root):
        manifest = legacy / f"{clip.clip_id}.json"
        if (manifest.exists() or manifest.is_symlink()) and revision_matches(
            read_cut_manifest(legacy, pin), pin
        ):
            verify_cut(legacy, pin, require_revision=True)
            return legacy

    cut_path = f"/api/projects/{quote(clip.project_id, safe='')}/clips/cut"
    payload = {
        "clipIds": [clip.clip_id],
        "authorizationConfirmed": True,
        "expectedClipVersion": clip.clip_version,
    }
    retry_deadline: float | None = None
    while True:
        credential = token()
        if retry_deadline is not None:
            _cut_retry_time_left(retry_deadline)
        response = _request(
            opener, "POST", research_base + cut_path, credential, payload
        )

        busy = False
        try:
            if response.oversized:
                raise ResearchCutError("Research cut response exceeded its size limit.")
            result = _json_object(response.body, "Research cut response")
            error = result.get("error")
            busy = (
                response.status == 503
                and isinstance(error, dict)
                and error.get("code") == "clip_cuts_busy"
            )
            if busy and retry_deadline is None:
                retry_deadline = monotonic() + MAX_CUT_RETRY_WAIT_SECONDS
        finally:
            # Recheck authorization and the exact revision after every cut response.
            # Only a busy response puts this check on the retry deadline.
            _assert_current_catalog(
                opener,
                catalog_base,
                catalog_path,
                token(),
                clip,
                retry_deadline=retry_deadline if busy else None,
            )

        if not busy:
            break

        # Research sends delta seconds. Use its normal delay for missing,
        # invalid, or zero values so an unavailable service cannot hot-loop.
        retry_after = (response.retry_after or "").strip()
        delay = float(retry_after) if re.fullmatch(r"[0-9]+", retry_after) else 0.0
        delay = delay or DEFAULT_CUT_RETRY_SECONDS
        assert retry_deadline is not None
        if delay >= _cut_retry_time_left(retry_deadline):
            raise ResearchCutBusyError("Research is busy. Try again shortly.")
        sleep(delay)

    if response.status != 200:
        failure = _known_download_failure(response.status, result, clip.video_id)
        if failure is not None:
            return ResearchAcquisitionFailure(clip.clip_id, failure)
        if response.status in (401, 403):
            raise ResearchCutAuthorizationError(
                "Research cut authorization was refused."
            )
        raise ResearchCutError(f"Research cut request failed (HTTP {response.status}).")

    _verify_cut_result(result, clip, root, package)
    _require_package_directory(root, package)
    verify_cut(package, pin, require_revision=True)
    return package


def prepare_logged_clip_audio(snapshot: Json, folder: Path, output: Path) -> Json:
    """Derive a zero-based project-profile WAV from an authorized logged cut.

    The caller must first authorize the current catalog revision and obtain the
    package through the existing cut acquisition path. Never use preview or
    alignment audio as media. The returned evidence is separate from any
    Timeline record anchors.
    """
    from .build_stage_receipt import hash_file
    from .logged_clip_audio import inspect_logged_cut_audio, logged_audio_timestamp_end
    from .media_preparation import MediaPreparationError, MediaTools
    from .music_input import inspect_music
    from .research_cut_binding import (
        copy_cut,
        cut_commits_transcript_clock,
        verified_transcript_clock,
        verify_cut,
    )

    clip = _frozen_clip(snapshot)
    duration_ms = clip.export_end_ms - clip.export_start_ms
    if duration_ms > 30 * 60_000:
        raise ResearchCutError("Logged clip exceeds the project audio range limit.")
    if (
        not output.is_absolute()
        or any(path.is_symlink() for path in (output, *output.parents))
        or output.exists()
    ):
        raise ResearchCutError("Choose a new private WAV output path.")
    tools = MediaTools()
    with tempfile.TemporaryDirectory(prefix="vera-logged-audio-") as staging:
        # Reverify the private copy before decoding; the original cut and its
        # sidecars are never modified or used as the output.
        cut = copy_cut(
            folder, snapshot, Path(staging).resolve() / "cut", require_revision=True
        )
        video, digest = verify_cut(cut, snapshot, require_revision=True)
        try:
            media = inspect_logged_cut_audio(video, tools=tools)
        except MediaPreparationError as error:
            raise ResearchCutError(
                "Logged clip audio is unavailable or cannot be verified."
            ) from error
        if (
            media.content_hash != digest
            or media.audio is None
            or media.audio_origin is None
            or media.audio_hash is None
        ):
            raise ResearchCutError("Logged clip has no verified audio stream.")
        start = Fraction(clip.export_start_ms, 1000)
        end = Fraction(clip.export_end_ms, 1000)
        manifest = _json_object(
            (cut / f"{clip.clip_id}.json").read_bytes(), "Research cut manifest"
        )
        # Only genuinely uncommitted legacy cuts can use clip-relative time.
        # Presence is separate from exact clock/digest verification.
        try:
            committed = cut_commits_transcript_clock(video)
        except (OSError, ValueError) as error:
            raise ResearchCutError(
                "Logged clip source clock could not be inspected."
            ) from error
        if committed and "transcriptClock" not in manifest:
            raise ResearchCutError(
                "Logged clip commits to a source clock but the manifest has no "
                "transcriptClock."
            )
        if "transcriptClock" in manifest:
            clock = verified_transcript_clock(cut, snapshot, media)
            if clock is None:
                raise ResearchCutError(
                    "Logged clip source clock could not be verified."
                )
            first = clock["firstFrame"]
            source_at_audio_origin = (
                Fraction(first["numerator"], first["denominator"])
                + media.audio_origin
                - media.pts_origin
            )
        else:
            source_at_audio_origin = start + media.audio_origin
        offset_start = start - source_at_audio_origin
        offset_end = end - source_at_audio_origin
        try:
            timestamped_end = logged_audio_timestamp_end(
                media.audio, media.audio_frames
            )
        except MediaPreparationError as error:
            raise ResearchCutError(
                "Logged clip timestamped audio end could not be verified."
            ) from error
        if (
            offset_start < 0
            or media.audio_origin + offset_end > timestamped_end
            or offset_end
            > Fraction(media.audio_samples, int(media.audio["sample_rate"]))
        ):
            raise ResearchCutError(
                "Logged clip audio does not cover the exact saved window."
            )
        first_sample = math.ceil(offset_start * 48_000)
        end_sample = math.ceil(offset_end * 48_000)
        wav = Path(staging).resolve() / "audio.wav"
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
                "mov",
                "-i",
                str(video),
                "-map",
                f"0:{media.audio['index']}",
                "-vn",
                "-sn",
                "-dn",
                "-af",
                f"aresample=48000,atrim=start_sample={first_sample}:end_sample={end_sample}",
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
        wav_hash = "sha256:" + hash_file(wav)
        if inspect_music(wav, wav_hash) != duration_ms * 48:
            raise ResearchCutError(
                "Logged clip audio cannot supply the exact saved window."
            )
        # Exclusive output: never replace another prepared artifact.
        with output.open("xb") as stream:
            stream.write(wav.read_bytes())
        return {
            "snapshot": snapshot,
            "cutHash": digest,
            "probeHash": media.probe_hash,
            "streamIndex": media.audio["index"],
            "sourceAudioHash": media.audio_hash,
            "firstSample": first_sample,
            "endSample": end_sample,
            "contentHash": wav_hash,
            "durationSamples": duration_ms * 48,
        }


def _frozen_clip(snapshot: Mapping[str, Any]) -> _FrozenClip:
    try:
        selection = snapshot["loggedSelection"]
        video = snapshot["video"]
        if not isinstance(selection, Mapping) or not isinstance(video, Mapping):
            raise TypeError
        frozen = _FrozenClip(
            clip_id=_canonical_uuid(snapshot["clipId"], "clip ID"),
            project_id=_canonical_uuid(
                snapshot["researchProjectId"], "Research project ID"
            ),
            catalog_video_id=_canonical_uuid(
                snapshot["catalogVideoId"], "catalog video ID"
            ),
            video_id=_required_string(video["youtubeVideoId"], "YouTube video ID"),
            clip_version=_positive_int(snapshot["clipVersion"], "clip version"),
            track_id=_canonical_uuid(selection["trackId"], "selection track ID"),
            transcript_version=_positive_int(
                selection["transcriptVersion"], "transcript version"
            ),
            export_start_ms=_nonnegative_int(
                selection["exportStartMs"], "selection start"
            ),
            export_end_ms=_positive_int(selection["exportEndMs"], "selection end"),
        )
    except (KeyError, TypeError) as error:
        raise ResearchCutError(
            "Frozen Research clip selection is incomplete."
        ) from error
    if (
        not re.fullmatch(r"[A-Za-z0-9_-]{11}", frozen.video_id)
        or frozen.export_end_ms <= frozen.export_start_ms
    ):
        raise ResearchCutError("Frozen Research clip selection is invalid.")
    return frozen


def _canonical_uuid(value: Any, label: str) -> str:
    if not isinstance(value, str):
        raise ResearchCutError(f"Frozen {label} is invalid.")
    try:
        canonical = str(uuid.UUID(value))
    except ValueError as error:
        raise ResearchCutError(f"Frozen {label} is invalid.") from error
    if value != canonical:
        raise ResearchCutError(f"Frozen {label} is not canonical.")
    return canonical


def _required_string(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value:
        raise ResearchCutError(f"Frozen {label} is invalid.")
    return value


def _positive_int(value: Any, label: str) -> int:
    if type(value) is not int or value <= 0:
        raise ResearchCutError(f"Frozen {label} is invalid.")
    return value


def _nonnegative_int(value: Any, label: str) -> int:
    if type(value) is not int or value < 0:
        raise ResearchCutError(f"Frozen {label} is invalid.")
    return value


def _export_root(value: Path) -> Path:
    root = Path(value)
    if not root.is_absolute() or "\0" in str(root):
        raise ResearchCutError("Research export root must be an absolute path.")
    normalized = Path(os.path.abspath(root))
    if (
        normalized == Path(normalized.anchor)
        or normalized.resolve(strict=False) != normalized
    ):
        raise ResearchCutError("Research export root must be a real trusted directory.")
    try:
        info = normalized.lstat()
    except FileNotFoundError:
        return normalized
    if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
        raise ResearchCutError("Research export root is not a real directory.")
    return normalized


def _existing_package(package: Path, root: Path) -> bool:
    try:
        info = package.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
        raise ResearchCutError("Existing Research clip package is not a directory.")
    _require_package_directory(root, package)
    return True


def _require_package_directory(root: Path, package: Path) -> None:
    try:
        root_info = root.lstat()
        package_info = package.lstat()
    except OSError as error:
        raise ResearchCutError(
            "Research clip package is missing or inaccessible."
        ) from error
    if (
        not stat.S_ISDIR(root_info.st_mode)
        or stat.S_ISLNK(root_info.st_mode)
        or not stat.S_ISDIR(package_info.st_mode)
        or stat.S_ISLNK(package_info.st_mode)
    ):
        raise ResearchCutError("Research clip package path is not trusted.")


def _loopback_origin(value: str, label: str) -> str:
    try:
        parsed = urlsplit(value)
        host = parsed.hostname
        port = parsed.port
        if (
            parsed.scheme != "http"
            or host is None
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path not in ("", "/")
            or parsed.query
            or parsed.fragment
            or port is None
            or not 1024 <= port <= 65535
        ):
            raise ValueError
        if host.lower() == "localhost":
            authority = f"localhost:{port}"
        else:
            address = ipaddress.ip_address(host)
            if not address.is_loopback:
                raise ValueError
            authority = (
                f"[{address.compressed}]:{port}"
                if address.version == 6
                else f"{address.compressed}:{port}"
            )
    except ValueError as error:
        raise ResearchCutError(
            f"{label} must be a bare HTTP loopback origin."
        ) from error
    return f"http://{authority}"


def _bearer_token(bearer: str | None = None) -> str:
    token = os.environ.get("VERA_RESEARCH_BEARER", "") if bearer is None else bearer
    if not token or len(token) > 4096 or not re.fullmatch(r"[\x21-\x7e]+", token):
        raise ResearchCutError("VERA_RESEARCH_BEARER is missing or invalid.")
    return token


def _cut_retry_time_left(deadline: float) -> float:
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise ResearchCutBusyError("Research is busy. Try again shortly.")
    return remaining


def _request(
    opener: Any,
    method: str,
    url: str,
    token: str,
    payload: Json | None = None,
    *,
    retry_deadline: float | None = None,
) -> _Response:
    data = (
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
        if payload is not None
        else None
    )
    headers = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = Request(url, data=data, headers=headers, method=method)
    timeout = (
        REQUEST_TIMEOUT_SECONDS
        if retry_deadline is None
        else _cut_retry_time_left(retry_deadline)
    )
    try:
        with opener.open(request, timeout=timeout) as response:
            return _read_response(response.status, response)
    except HTTPError as error:
        try:
            return _read_response(error.code, error)
        finally:
            error.close()
    except (URLError, TimeoutError, OSError, HTTPException):
        if retry_deadline is not None:
            _cut_retry_time_left(retry_deadline)
        raise ResearchCutError("Research local service request failed.") from None


def _read_response(status: int, response: Any) -> _Response:
    body = response.read(MAX_RESPONSE_BYTES + 1)
    return _Response(
        status=status,
        body=body[:MAX_RESPONSE_BYTES],
        oversized=len(body) > MAX_RESPONSE_BYTES,
        retry_after=response.headers.get("Retry-After") if status == 503 else None,
    )


def _json_object(raw: bytes, label: str) -> Json:
    try:
        value = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ResearchCutError(f"{label} is not valid JSON.") from error
    if not isinstance(value, dict):
        raise ResearchCutError(f"{label} must be a JSON object.")
    return cast(Json, value)


def _assert_current_catalog(
    opener: Any,
    catalog_origin: str,
    path: str,
    token: str,
    clip: _FrozenClip,
    *,
    retry_deadline: float | None = None,
) -> None:
    response = _request(
        opener, "GET", catalog_origin + path, token, retry_deadline=retry_deadline
    )
    if response.oversized:
        raise ResearchCutError("Research catalog response exceeded its size limit.")
    if response.status in (401, 403):
        raise ResearchCutAuthorizationError(
            "Research catalog authorization was refused."
        )
    if response.status != 200:
        raise ResearchCutError(
            f"Research catalog request failed (HTTP {response.status})."
        )
    record = _json_object(response.body, "Research catalog response")
    selection = record.get("selection")
    video = record.get("video")
    if not isinstance(selection, Mapping) or not isinstance(video, Mapping):
        raise ResearchCutError("Current Research catalog clip is incomplete.")
    if (
        record.get("id") != clip.clip_id
        or record.get("projectId") != clip.project_id
        or record.get("catalogVideoId") != clip.catalog_video_id
        or record.get("version") != clip.clip_version
        or type(record.get("version")) is not int
        or video.get("youtubeVideoId") != clip.video_id
        or selection.get("trackId") != clip.track_id
        or selection.get("transcriptVersion") != clip.transcript_version
        or type(selection.get("transcriptVersion")) is not int
        or selection.get("exportStartMs") != clip.export_start_ms
        or type(selection.get("exportStartMs")) is not int
        or selection.get("exportEndMs") != clip.export_end_ms
        or type(selection.get("exportEndMs")) is not int
    ):
        raise ResearchCutError(
            "Research catalog no longer matches the frozen clip selection."
        )


def _known_download_failure(status: int, body: Json, video_id: str) -> str | None:
    if status != 422:
        return None
    error = body.get("error")
    if not isinstance(error, Mapping):
        return None
    message = error.get("message")
    if (
        error.get("code") != "clip_cut_failed"
        or error.get("retryable") is not False
        or not isinstance(message, str)
    ):
        return None
    prefix = f"Media provider exited with code 1: ERROR: [youtube] {video_id}: "
    if message.startswith(prefix) and len(message) > len(prefix):
        return message
    return None


def _verify_cut_result(
    body: Json, clip: _FrozenClip, root: Path, package: Path
) -> None:
    results = body.get("clips")
    if not isinstance(results, list) or len(results) != 1:
        raise ResearchCutError("Research cut response did not contain one clip.")
    item = results[0]
    if not isinstance(item, Mapping):
        raise ResearchCutError("Research cut response clip is invalid.")
    expected_folder = str(package)
    expected_media = str(package / f"{clip.clip_id}.mp4")
    expected_manifest = str(package / f"{clip.clip_id}.json")
    subtitles = item.get("subtitlePaths")
    if (
        item.get("clipId") != clip.clip_id
        or item.get("videoId") != clip.video_id
        or item.get("folder") != expected_folder
        or item.get("mediaPath") != expected_media
        or item.get("manifestPath") != expected_manifest
        or not isinstance(subtitles, list)
        or not 1 <= len(subtitles) <= 2
        or any(not isinstance(path, str) for path in subtitles)
    ):
        raise ResearchCutError("Research cut response path or identity is invalid.")
    subtitle_names = [Path(path).name for path in subtitles]
    if any(
        Path(path).parent != package
        or not re.fullmatch(
            re.escape(clip.clip_id) + r"\.[a-zA-Z0-9-]{2,35}\.srt", Path(path).name
        )
        for path in subtitles
    ):
        raise ResearchCutError("Research cut response subtitle path is invalid.")
    if (
        len(subtitles) != len(set(subtitles))
        or f"{clip.clip_id}.en.srt" not in subtitle_names
    ):
        raise ResearchCutError("Research cut response subtitle set is invalid.")
