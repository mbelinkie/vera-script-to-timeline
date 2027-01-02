"""Freeze explicitly located, hash-verified PCM music before the Node v2 compiler.

This module never searches for media or modifies a user's source files. The
``event:<stable music event UUID>`` key is the only accepted music locator.
"""

from __future__ import annotations

import copy
import hashlib
import os
import stat
import wave
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .build_jobs import BuildJobError

# Each saved role's first-choice track. An overlapping sound takes another (#1194).
SOUND_LANES = {"music": 5, "ambience": 6, "effects": 7, "dialogue": 8}

# The Producer's December 21 sound rules (#646). Levels and ducking are separate.
DEFAULT_ROW_AUDIO_TREATMENT: dict[str, Any] = {
    "defaultFadeMs": {"music": 1000, "ambience": 500, "effects": 0, "dialogue": 0},
    "speechOverNarration": "warn",
}


def spare_sound_track(index: int) -> dict[str, Any]:
    """The track the compiler adds when no saved role already uses this one."""
    return {
        "id": f"sound-a{index}",
        "kind": "audio",
        "index": index,
        "name": f"A{index} Sound",
    }


def assign_sound_lanes(
    sounds: Sequence[tuple[int, int, int]], lanes: Sequence[int]
) -> list[int | None]:
    """Recompute the compiler's track for each (first choice, start, end) sound.

    This mirrors ``assignSoundLanes`` in row-audio-music.ts: start order, saved
    order on a tie, the first choice when it is free, then the lowest free track.
    """
    busy_until = dict.fromkeys(lanes, 0)
    picked: list[int | None] = [None] * len(sounds)
    for position in sorted(range(len(sounds)), key=lambda item: sounds[item][1]):
        home, start, end = sounds[position]
        free = [lane for lane in lanes if busy_until[lane] <= start]
        if not free:
            continue
        lane = home if home in free else free[0]
        busy_until[lane] = end
        picked[position] = lane
    return picked


def highest_sound_lane(view: Mapping[str, Any]) -> int:
    """The last audio track a delivery view puts a sound on, or 0."""
    used = {
        event["trackId"]
        for event in view["events"]
        if event.get("kind") in {"music", "row_audio"}
    }
    return max((t["index"] for t in view["tracks"] if t["id"] in used), default=0)


def freeze_row_audio_treatment(
    dependencies: dict[str, Any], treatment: Mapping[str, Any] | None
) -> None:
    """Freeze the sound defaults into compiler inputs that carry none."""
    if treatment is not None:
        dependencies.setdefault("rowAudioTreatment", copy.deepcopy(dict(treatment)))


def match_row_audio_treatment(
    dependencies: dict[str, Any], treatment: Mapping[str, Any] | None
) -> None:
    """Compile with a finished build's sound defaults, or none if it had none."""
    dependencies.pop("rowAudioTreatment", None)
    freeze_row_audio_treatment(dependencies, treatment)


def music_event_id(document_id: str, span_id: str, artifact_id: str) -> str:
    digest = hashlib.sha256(
        f"music:{document_id}:{span_id}:{artifact_id}".encode()
    ).hexdigest()[:32]
    return (
        f"{digest[:8]}-{digest[8:12]}-5{digest[13:16]}-8{digest[17:20]}-{digest[20:]}"
    )


def research_music_cue(span: dict[str, Any], ordinal: int) -> str:
    selection = span["source"]["researchSelection"]
    return f"{selection['title']!r}, cue {ordinal} (span {span['id']})"


def research_music_error(cue: str, reason: str) -> BuildJobError:
    return BuildJobError(
        f"{reason}: saved Research Music {cue}. "
        "Resolve the saved selection again, or fix the source/profile."
    )


def fills_research_range(samples: int, selection: dict[str, Any]) -> bool:
    """Whether prepared PCM covers a saved range, which is in whole milliseconds.

    A sound rarely ends on a whole millisecond, so its last one may be partly
    filled: up to 47 samples short at 48 kHz. A whole missing one is refused.
    """
    short = (selection["endMs"] - selection["startMs"]) * 48 - samples
    return 0 <= short < 48


def _plain_music_path(raw: str) -> Path:
    path = Path(raw)
    if not path.is_absolute():
        raise BuildJobError("music locator must be an absolute local path")
    path = path.absolute()
    if any(node.is_symlink() for node in (path, *path.parents)):
        raise BuildJobError(f"music symbolic link is not permitted: {path.name}")
    return path


def inspect_music(
    path: Path,
    expected_hash: str,
    *,
    research_cue: str | None = None,
    stereo: bool = False,
) -> int:
    """Verify bytes and exact 48-kHz, mono, 16-bit PCM frame count.

    ``stereo`` is for the show's own Intro and Outro music, which is delivered as
    the file is: stereo, 16 or 24 bits (#2559).
    """

    def failure(reason: str) -> BuildJobError:
        if research_cue is not None:
            if reason == "music content hash mismatch":
                reason = "Prepared WAV bytes changed (music content hash mismatch)"
            return research_music_error(research_cue, reason)
        return BuildJobError(f"{reason}: {path.name}")

    try:
        path = _plain_music_path(str(path))
    except BuildJobError:
        if research_cue is not None:
            raise research_music_error(
                research_cue, "Prepared Research Music locator is not safe"
            ) from None
        raise
    try:
        descriptor = os.open(
            path, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0)
        )
    except OSError as error:
        if research_cue is not None and isinstance(error, FileNotFoundError):
            raise research_music_error(
                research_cue, "Prepared Research Music is missing"
            ) from None
        raise failure("music file cannot be opened safely") from error
    if not stat.S_ISREG(os.fstat(descriptor).st_mode):
        os.close(descriptor)
        raise failure("music file must be regular")
    try:
        with os.fdopen(descriptor, "rb") as stream:
            before = os.fstat(stream.fileno())
            if not stat.S_ISREG(before.st_mode):
                raise failure("music file must be regular")
            try:
                with wave.open(stream, "rb") as wav:
                    if (
                        wav.getnchannels() != (2 if stereo else 1)
                        or wav.getframerate() != 48000
                        or wav.getcomptype() != "NONE"
                        or wav.getsampwidth() not in ((2, 3) if stereo else (2,))
                        or wav.getnframes() < 1
                    ):
                        raise failure(
                            "Intro and Outro music requires a 48kHz stereo PCM WAV"
                            if stereo
                            else "music file requires 48kHz mono PCM16 WAV"
                        )
                    width = wav.getsampwidth() * wav.getnchannels()
                    sample_count = wav.getnframes()
                    total = 0
                    while total < sample_count:
                        chunk = wav.readframes(min(65536, sample_count - total))
                        if not chunk or len(chunk) % width:
                            raise failure("music WAV data is truncated")
                        total += len(chunk) // width
                    if total != sample_count:
                        raise failure("music WAV data is truncated")
            except (EOFError, wave.Error, OSError) as error:
                raise failure("invalid music WAV file") from error
            stream.seek(0)
            digest = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
            after = os.fstat(stream.fileno())
            if (before.st_ino, before.st_dev, before.st_size, before.st_mtime_ns) != (
                after.st_ino,
                after.st_dev,
                after.st_size,
                after.st_mtime_ns,
            ):
                raise failure("music file changed while reading")
            if (path.stat().st_ino, path.stat().st_dev) != (
                before.st_ino,
                before.st_dev,
            ):
                raise failure("music file was replaced")
            if f"sha256:{digest.hexdigest()}" != expected_hash:
                raise failure("music content hash mismatch")
            return sample_count
    except OSError as error:
        raise failure("music file read failed") from error


@dataclass(frozen=True)
class MusicResolution:
    dependencies: dict[str, Any]
    media_paths: dict[str, str]
    pins: tuple[tuple[Path, str, int], ...]
    missing_paths: tuple[Path, ...]
    research_cues: tuple[str | None, ...]
    stereo: frozenset[Path] = frozenset()


def resolve_music_bindings(
    document: dict[str, Any], dependencies: dict[str, Any], media_paths: dict[str, Any]
) -> MusicResolution:
    """Return new effective inputs; never mutate originals or discover files."""
    effective = copy.deepcopy(dependencies)
    paths = copy.deepcopy(media_paths)
    spans = document.get("rowAudioSpans", [])
    if not isinstance(spans, list):
        raise BuildJobError("invalid frozen music spans")
    existing = effective.get("musicBindings", [])
    if not isinstance(existing, list):
        raise BuildJobError("invalid frozen music binding array")
    prior: dict[str, dict[str, Any]] = {}
    for entry in existing:
        if not isinstance(entry, dict) or not isinstance(entry.get("spanId"), str):
            raise BuildJobError("invalid music binding")
        if entry["spanId"] in prior:
            raise BuildJobError("duplicate music binding")
        prior[entry["spanId"]] = entry
    bindings: list[dict[str, Any]] = []
    pins: list[tuple[Path, str, int]] = []
    missing: list[Path] = []
    research_cues: list[str | None] = []
    used: set[str] = set()
    show_music = set(effective.get("introOutro", {}).get("musicSpanIds", []))
    stereo_paths: set[Path] = set()
    ready_roles: set[str] = set()
    for ordinal, span in enumerate(spans, 1):
        if not isinstance(span, dict) or not isinstance(span.get("source"), dict):
            raise BuildJobError("invalid frozen music source")
        span_id = span.get("id")
        source = span["source"]
        settings = span.get("settings")
        if isinstance(settings, dict) and settings.get("level") == "low":
            effective.setdefault("rowAudioLowAttenuationDb", -15)
        if not isinstance(span_id, str) or span_id in used:
            raise BuildJobError("duplicate or invalid music span ID")
        used.add(span_id)
        if not all(
            isinstance(source.get(key), str) for key in ("artifactId", "contentHash")
        ):
            raise BuildJobError("music source lacks pinned artifact/hash")
        old = prior.get(span_id)
        if old and old.get("source") != source:
            raise BuildJobError("music binding source identity mismatch")
        key = f"event:{music_event_id(document['id'], span_id, source['artifactId'])}"
        raw = paths.get(key)
        if raw is not None and not isinstance(raw, str):
            raise BuildJobError("invalid music locator")
        selection = source.get("researchSelection")
        clip = source.get("researchClipAudio")
        cue = research_music_cue(span, ordinal) if selection is not None else None
        try:
            path = _plain_music_path(raw) if raw is not None else None
        except BuildJobError:
            if cue is not None:
                raise research_music_error(
                    cue, "Prepared Research Music locator is not safe"
                ) from None
            raise
        filename = (
            path.name
            if path is not None
            else (old or {}).get("displayFilename", source["artifactId"])
        )
        if path is None or not path.exists():
            if clip is not None:
                raise BuildJobError("Prepared logged clip audio is missing")
            if cue is not None:
                reason = (
                    "Prepared Research Music is missing "
                    "(previously ready music disappeared)"
                    if old and old.get("status") == "ready"
                    else "Prepared Research Music is missing"
                )
                raise research_music_error(cue, reason)
            if old and old.get("status") == "ready":
                raise BuildJobError(f"previously ready music disappeared: {filename}")
            if path is not None:
                missing.append(path)
                paths.pop(key)
            binding = {
                "spanId": span_id,
                "source": source,
                "displayFilename": filename,
                "status": "missing",
            }
        else:
            stereo = span_id in show_music
            if stereo:
                stereo_paths.add(path)
            samples = inspect_music(
                path, source["contentHash"], research_cue=cue, stereo=stereo
            )
            if cue is not None and not fills_research_range(samples, selection):
                raise research_music_error(
                    cue, "Prepared Research Music duration differs from its saved range"
                )
            if clip is not None:
                window = clip["snapshot"]["loggedSelection"]
                if (
                    samples != clip["endSample"] - clip["firstSample"]
                    or samples != (window["exportEndMs"] - window["exportStartMs"]) * 48
                ):
                    raise BuildJobError(
                        "Prepared clip audio duration differs from its saved window"
                    )
            binding = {
                "spanId": span_id,
                "source": source,
                "displayFilename": filename,
                "status": "ready",
                "sampleRate": 48000,
                "channels": 2 if stereo else 1,
                "durationSamples": samples,
            }
            pins.append((path, source["contentHash"], samples))
            ready_roles.add(span.get("role", "music"))
            research_cues.append(cue)
        if old and old != binding:
            if cue is not None:
                raise research_music_error(cue, "Prepared music binding changed")
            raise BuildJobError(f"prepared music binding changed: {filename}")
        bindings.append(binding)
    if set(prior) - used:
        raise BuildJobError("unreferenced frozen music binding")
    if spans:
        effective["musicBindings"] = bindings
    lanes = SOUND_LANES
    for role in sorted(ready_roles, key=lambda value: lanes.get(value, 99)):
        if role not in {"music", "effects", "dialogue", "ambience"}:
            raise BuildJobError("row audio role is reserved but not implemented")
        index = lanes[role]
        roles = effective["roles"]
        tracks = effective["tracks"]
        key = f"{role}TrackId"
        track_id = roles.get(key, f"{role}-a{index}")
        if track_id == roles.get("narrationTrackId") or track_id in roles.get(
            "sourceAudioTrackIds", []
        ):
            raise BuildJobError(f"{role} A{index} role overlaps another audio role")
        if any(
            roles.get(f"{other}TrackId") == track_id for other in lanes if other != role
        ):
            raise BuildJobError("row audio roles must use distinct tracks")
        at_index = [
            track
            for track in tracks
            if track.get("kind") == "audio" and track.get("index") == index
        ]
        if at_index and any(track.get("id") != track_id for track in at_index):
            raise BuildJobError(
                f"{role} A{index} is already occupied by another audio track"
            )
        named = [track for track in tracks if track.get("id") == track_id]
        if named and any(
            track.get("kind") != "audio" or track.get("index") != index
            for track in named
        ):
            raise BuildJobError(f"{role} track identity is not A{index} audio")
        if not named:
            tracks.append(
                {
                    "id": track_id,
                    "kind": "audio",
                    "index": index,
                    "name": f"A{index} {role.title()}",
                }
            )
        roles[key] = track_id
    return MusicResolution(
        effective,
        paths,
        tuple(pins),
        tuple(missing),
        tuple(research_cues),
        frozenset(stereo_paths),
    )


def verify_music_pins(resolution: MusicResolution) -> None:
    for (path, expected_hash, expected_samples), cue in zip(
        resolution.pins, resolution.research_cues, strict=True
    ):
        if cue is not None and not path.exists():
            raise research_music_error(cue, "Prepared Research Music is missing")
        samples = inspect_music(
            path, expected_hash, research_cue=cue, stereo=path in resolution.stereo
        )
        if samples != expected_samples:
            if cue is not None:
                raise research_music_error(
                    cue, "Prepared Research Music duration changed"
                )
            raise BuildJobError(f"music sample duration changed: {path.name}")
    for path in resolution.missing_paths:
        if path.exists() or path.is_symlink():
            raise BuildJobError(f"missing music changed after freeze: {path.name}")
