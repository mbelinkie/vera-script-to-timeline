"""Turn a script's Intro and Outro into the ordinary parts a Build makes (#2559).

The show's files live in the host's private asset folder, never in this repository.
Prep Media copies the ones a script uses into the project, then writes the Intro's two
shots, the Outro's held ending, their Swish and their music into this build's copy of
the script. The saved script never changes.
"""

from __future__ import annotations

import hashlib
import math
import os
import shutil
import subprocess
import tempfile
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Any

from .build_stage_receipt import hash_file
from .media_preparation import MediaInspection, MediaTools, inspect_media, wire
from .music_input import inspect_music, music_event_id
from .prep_media_inputs import read_json_object
from .v2_package import INTRO_ANIMATION_KEY, INTRO_PICTURE_KEY, _compiler_hash

Json = dict[str, Any]
SHOT_SWISH_FRAMES = 6
# The first frame, held before the closing animation to feed a Swish into it.
LEAD_FRAMES = 8
# More than a Swish needs, and room to trim in Resolve.
TAIL_SECONDS = Fraction(2)


class ShowFilesError(ValueError):
    """A show file this script needs is missing or changed. Names the file."""


def _uuid(*parts: object) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, ":".join(map(str, ("vera", *parts)))))


def intro_outro_items(document: Mapping[str, Any]) -> dict[str, Json]:
    """The saved Intro and Outro whose rows are still in the script."""
    rows = {row["id"] for row in document["activeDraft"]["blocks"]}
    return {
        item["kind"]: item
        for item in document.get("introOutro", [])
        if item["rowId"] in rows
    }


@dataclass
class IntroOutroBuild:
    document: Json
    dependencies: Json
    media_paths: Json
    show_files: Path
    media_root: Path
    tools: MediaTools
    cut_sources: dict[str, Path] = field(default_factory=dict)
    fingerprint: list[str] = field(default_factory=list)
    # The clip whose first frame is each item's picture cut.
    _cuts: dict[str, str] = field(default_factory=dict)
    _versions: dict[str, Json] = field(default_factory=dict)
    _music_paths: dict[str, Path] = field(default_factory=dict)
    _outro_span: str | None = None
    _closing_source: Path | None = None

    def __post_init__(self) -> None:
        items = intro_outro_items(self.document)
        if not items:
            return
        listing = self.show_files / "intro-outro" / "versions.json"
        if not listing.is_file():
            raise ShowFilesError("The show's Intro and Outro files are not set up.")
        versions = {
            version["id"]: version for version in read_json_object(listing)["versions"]
        }
        self.dependencies["introOutro"] = {"items": [], "musicSpanIds": []}
        for kind, item in sorted(items.items()):
            pin = item["version"]
            version = versions.get(pin["id"])
            if version is None or not isinstance(version.get("resolve"), dict):
                raise ShowFilesError(
                    f'The show version "{pin["name"]}" is not set up on this computer.'
                )
            self._versions[kind] = version
            self._music_paths[kind] = self._show_file(
                version["resolve"][f"{kind}Music"], suffix=".wav"
            )
            self.dependencies["introOutro"]["items"].append(
                {"kind": kind, "rowId": item["rowId"], "version": dict(pin)}
            )
        if "intro" in items:
            self._expand_intro(items["intro"])
        if "outro" in items:
            self._closing_source = self._show_file(
                self._versions["outro"]["resolve"]["closing"]
            )
            if not self._spoken(items["outro"]["rowId"]):
                self._bind_closing()
        self.rehash()

    def rehash(self) -> None:
        """Rebind this build's changed copy of the script to its compiler inputs."""
        frozen = self.dependencies["document"]
        text = "\n".join(
            row["text"]
            for row in self.document["activeDraft"]["blocks"]
            if row["type"] == "narration"
        )
        frozen["textHash"] = "sha256:" + hashlib.sha256(text.encode()).hexdigest()
        self.document.pop("liveContentHash")
        self.document["liveContentHash"] = _compiler_hash(self.document)
        frozen["contentHash"] = self.document["liveContentHash"]

    def _rows(self) -> list[Json]:
        rows: list[Json] = self.document["activeDraft"]["blocks"]
        return rows

    def _row(self, row_id: str) -> Json:
        return next(row for row in self._rows() if row["id"] == row_id)

    def _spoken(self, row_id: str) -> bool:
        return any(
            token.get("spoken") is not False
            for token in self._row(row_id).get("tokens", [])
        )

    def _show_file(self, record: Mapping[str, Any], *, suffix: str = "") -> Path:
        """Copy one verified show file into this project, or stop with its name."""
        source = Path(record["path"])
        if not source.is_file():
            raise ShowFilesError(f"The show file {source.name} is missing.")
        digest = "sha256:" + hash_file(source)
        if digest != record["sha256"]:
            raise ShowFilesError(
                f"The show file {source.name} changed after it was set up. "
                "Set it up again as a new version."
            )
        self.fingerprint.append(digest)
        folder = self.media_root / "Show"
        folder.mkdir(exist_ok=True)
        copy = folder / (digest.removeprefix("sha256:") + (suffix or source.suffix))
        if not copy.exists():
            _publish(copy, lambda path: shutil.copyfile(source, path))
        elif "sha256:" + hash_file(copy) != digest:
            raise ShowFilesError(f"This project's copy of {source.name} changed.")
        return copy

    def _inspect(self, path: Path) -> MediaInspection:
        return inspect_media(
            path, video_stream_index=0, audio_stream_index=None, tools=self.tools
        )

    def _fps(self) -> Fraction:
        rate = self.dependencies["timeline"]["frameRate"]
        return Fraction(rate["numerator"], rate["denominator"])

    def _at_timeline_rate(self, source: Path, lead: int = 0, frames: int = 0) -> Path:
        """The animation at its real speed in the Build's frames, ends held if asked."""
        fps = self._fps()
        if self._inspect(source).rate == fps and not lead and not frames:
            return source
        # A new name prevents reuse of an older closing clip with the wrong hold.
        hold = f"closing-{frames}" if frames else "0"
        name = f"{source.stem}-{fps.numerator}-{fps.denominator}-{lead}-{hold}.mov"
        made = source.with_name(name)
        if not made.exists():
            _publish(
                made, lambda path: _conform(source, path, fps, lead, frames, self.tools)
            )
        self.fingerprint.append(name)
        return made

    def _descriptor(self, path: Path, name: str, owner: Json, start: int) -> Json:
        media = self._inspect(path)
        payload_id = _uuid("intro-outro", self.document["id"], name, media.content_hash)
        media_id = _uuid("intro-outro-media", media.content_hash)
        frames = len(media.video_frames)
        descriptor = {
            "payloadId": payload_id,
            "owner": owner,
            "mediaReferenceId": media_id,
            "sourceSnapshot": {
                "system": "local_import",
                "snapshotId": media_id,
                "version": 1,
                "packageId": media_id,
                "contentHash": media.content_hash,
                "probeHash": media.probe_hash,
            },
            "logicalSourceBounds": {
                "startFrame": 0,
                "endFrame": frames,
                "frameRate": wire(media.rate),
            },
            "sourceFrameMap": {
                "packageFrameZeroLogicalFrame": 0,
                "packageVideoPtsOrigin": wire(media.pts_origin),
                "loggedTimeAtPackageFrameZero": wire(Fraction(0)),
                "decodedPackageFrameRate": wire(media.rate),
                "decodedPackageFrameCount": frames,
                "packageVideoTimeBase": wire(media.time_base),
                "sourceAudioStreamMappings": [],
                "descriptorHash": media.probe_hash,
                "probeHash": media.probe_hash,
            },
            "occurrenceSourceInFrame": start,
            "selectedSourceRange": None,
            "preparedMediaRequirementKey": None,
        }
        self.dependencies["occurrenceResolutions"].append(descriptor)
        self.cut_sources[payload_id] = path
        return descriptor

    def _payload(self, descriptor: Json) -> Json:
        return {
            "kind": "visual",
            "payloadId": descriptor["payloadId"],
            "pictureKind": "clip",
            "source": {
                "kind": "media_reference",
                "mediaReferenceId": descriptor["mediaReferenceId"],
            },
            "audioPolicy": "mute",
            "framingPolicy": "contain",
        }

    def _clip_row(
        self, row: Json, row_id: str, order: str, path: Path, start: int, frames: int
    ) -> Json:
        owner = {"kind": "visual_only_block", "blockId": row_id}
        descriptor = self._descriptor(path, row_id, owner, start)
        selected = {"startFrame": start, "durationFrames": frames}
        descriptor["selectedSourceRange"] = {
            "startFrame": start,
            "endFrame": start + frames,
        }
        return {
            "type": "visual_only",
            "id": row_id,
            "orderKey": order,
            "version": row["version"],
            "payload": self._payload(descriptor),
            "visualOnlyTiming": {
                "kind": "visual_only",
                "selectedSourceRange": selected,
            },
        }

    def _drop_timing(self, row_id: str) -> None:
        """A row that is now a clip has no narration of its own."""
        for key in (
            "narrationTimingMaps",
            "narrationBoundaryEvidence",
            "narrationQuietGapEvidence",
        ):
            if key in self.dependencies:
                self.dependencies[key] = [
                    entry
                    for entry in self.dependencies[key]
                    if entry.get("blockId") != row_id
                ]

    def _expand_intro(self, item: Json) -> None:
        show = self._versions["intro"]["resolve"]
        picture = item.get("picture")
        if picture is None:
            raise ShowFilesError(
                "The Intro has no picture in its bubble. Choose one before building."
            )
        chosen = (
            self.show_files
            / self.document["projectId"]
            / picture["projectRelativeLocator"]
        )
        saved = self._show_file({"path": chosen, "sha256": picture["contentHash"]})
        self.media_paths[INTRO_PICTURE_KEY] = str(saved)
        row = self._row(item["rowId"])
        first_id = _uuid("intro-shot-1", item["id"])
        shots = []
        for index, (record, seconds) in enumerate(
            zip(show["shots"], show["shotSeconds"], strict=True)
        ):
            original = self._show_file(record)
            path = self._at_timeline_rate(original)
            frames = round(Fraction(seconds).limit_denominator(100_000) * self._fps())
            # The second shot starts just far enough in to feed the Swish into it.
            start = SHOT_SWISH_FRAMES // 2 if index else 0
            if not index:
                animation = self._inspect(original)
                self.media_paths[INTRO_ANIMATION_KEY] = str(original)
            shots.append(
                self._clip_row(
                    row,
                    row["id"] if index else first_id,
                    row["orderKey"] + ("0" if index else ""),
                    path,
                    start,
                    frames,
                )
            )
        rows = self._rows()
        at = rows.index(row)
        rows[at : at + 1] = shots
        self._drop_timing(row["id"])
        pairs = self.document.setdefault("rowTransitions", [])
        for pair in pairs:
            if pair["toRowId"] == row["id"]:
                pair["toRowId"] = first_id
        pairs.append(
            {
                "id": _uuid("intro-shot-swish", item["id"]),
                "fromRowId": first_id,
                "toRowId": row["id"],
                "effect": "Swish",
                "settings": {
                    "durationFrames": SHOT_SWISH_FRAMES,
                    "alignment": "center",
                },
                "state": "active",
            }
        )
        for span in self.document.get("rowAudioSpans", []):
            point = span.get("timing", {}).get("timelineIn", {})
            if span["startRowId"] == row["id"]:
                span["startRowId"] = first_id
            if point.get("kind") == "row_edge" and point["blockId"] == row["id"]:
                point["blockId"] = first_id
        self._cuts["intro"] = shots[0]["payload"]["payloadId"]
        at_100 = self._versions["intro"]["intro"]["bubble"]["width"]
        place = item["placement"]
        # The script stores percent of the frame, down and clockwise. Fusion moves the
        # picture in shares of its own width at Size 1, up and counterclockwise.
        self.dependencies["introOutro"]["bubble"] = {
            "blockId": first_id,
            "title": show["title"],
            "animationHash": animation.content_hash,
            "animationRate": wire(animation.rate),
            "animationFrames": len(animation.video_frames),
            "pictureHash": picture["contentHash"],
            "size": round(place["size"] / 100, 4),
            "centerX": round(0.5 + place["x"] / at_100, 6),
            "centerY": round(0.5 - place["y"] / at_100, 6),
            "angle": -place["rotation"] or 0,
            "photoBoost": round(place["photoBoost"] / 100, 4),
        }

    def _bind_closing(self, spoken_seconds: Fraction | None = None) -> None:
        """Play the closing animation once, then hold its last frame past the row."""
        item = intro_outro_items(self.document)["outro"]
        version = self._versions["outro"]
        source = self._closing_source
        assert source is not None  # The original was verified before handoff reuse.
        fps = self._fps()
        plain = self._inspect(source)
        source_frames = len(plain.video_frames)
        # Preserve the real speed, with at least one frame showing the actual end.
        animation = max(
            math.ceil(source_frames * fps / plain.rate),
            math.ceil((source_frames - 1) * fps / plain.rate) + 1,
        )
        # A row with no words lasts until the music does.
        seconds = spoken_seconds or Fraction(
            version["outro"]["musicSeconds"] - version["outro"]["hitSeconds"]
        ).limit_denominator(100_000)
        frames = max(animation, math.floor(seconds * fps))
        # A spoken interval rounds up in the compiler; allow that extra frame.
        row_frames = (
            max(frames, math.ceil(seconds * fps))
            if spoken_seconds is not None
            else frames
        )
        held = self._at_timeline_rate(
            source, LEAD_FRAMES, row_frames + math.ceil(TAIL_SECONDS * fps)
        )
        row = self._row(item["rowId"])
        if spoken_seconds is None:
            rows = self._rows()
            rows[rows.index(row)] = self._clip_row(
                row, row["id"], row["orderKey"], held, LEAD_FRAMES, frames
            )
            self._drop_timing(row["id"])
            self._cuts["outro"] = self._row(row["id"])["payload"]["payloadId"]
            return
        self.dependencies["introOutro"]["outroMinimumFrames"] = animation
        sequence = row.get("primaryVisualSequence") or {
            "id": _uuid("outro-sequence", item["id"]),
            "version": 1,
        }
        slot_id = _uuid("outro-slot", item["id"])
        owner = {
            "kind": "primary_slot",
            "sequenceId": sequence["id"],
            "slotId": slot_id,
        }
        descriptor = self._descriptor(held, row["id"], owner, LEAD_FRAMES)
        row["primaryVisualSequence"] = {
            **sequence,
            "slots": [
                {
                    "id": slot_id,
                    "kind": "content",
                    "version": 1,
                    "relation": {"kind": "base"},
                    "boundaryBefore": {"kind": "row_start"},
                    "playoutPolicy": "match_structural_interval",
                    "payload": {
                        **self._payload(descriptor),
                        "sourceUsage": {"sourceInFrame": LEAD_FRAMES},
                    },
                }
            ],
        }
        self._cuts["outro"] = descriptor["payloadId"]

    def bind_spoken_outro(self) -> None:
        """Once narration is measured, make the ending as long as the Outro's row."""
        items = intro_outro_items(self.document)
        if "outro" not in items or "outro" in self._cuts:
            return
        row_id = items["outro"]["rowId"]
        audio = next(
            entry["audio"]
            for entry in (
                *self.dependencies["narrationTimingMaps"],
                *self.dependencies.get("narrationBoundaryEvidence", []),
            )
            if entry["blockId"] == row_id
        )
        self._bind_closing(Fraction(audio["durationSamples"], audio["sampleRate"]))
        self.rehash()

    def place_music(self, needs: Mapping[str, Any]) -> None:
        """Pin each file so its hit is in the same frame as the picture cut."""
        rate = self.dependencies["timeline"]["frameRate"]
        fps = Fraction(rate["numerator"], rate["denominator"])
        total = needs["durationFrames"]
        starts = {
            need["payloadId"]: need["recordRange"]["startFrame"]
            for need in needs["requirements"]
        }
        items = intro_outro_items(self.document)
        for kind, payload_id in sorted(self._cuts.items()):
            version, item, cut = self._versions[kind], items[kind], starts[payload_id]
            show = version["resolve"]
            path = self._music_paths[kind]
            samples = inspect_music(path, show[f"{kind}Music"]["sha256"], stereo=True)
            available = math.floor(Fraction(samples, 48_000) * fps)
            hit_seconds = (
                version["intro"]["musicLeadSeconds"]
                if kind == "intro"
                else version["outro"]["hitSeconds"]
            )
            # Rounding down keeps the hit inside the first frame of the new picture.
            hit = math.floor(Fraction(hit_seconds).limit_denominator(100_000) * fps)
            end = min(available, hit + total - cut)
            timing: Json
            if kind == "intro":
                head = max(0, hit - cut)
                row_id = self.dependencies["introOutro"]["bubble"]["blockId"]
                timing = {
                    "sourceInFrame": head,
                    "sourceOutFrame": end,
                    "timelineIn": {"kind": "frame", "frame": cut - hit + head},
                }
            else:
                word = self._outro_word(item)
                row_id = word["blockId"]
                timing = {
                    "sourceOutFrame": end,
                    "timelineIn": {"kind": "word", "anchor": word},
                    "timelineOut": {"kind": "frame", "frame": cut + end - hit},
                }
            span_id = _uuid("intro-outro-music", item["id"])
            digest = show[f"{kind}Music"]["sha256"]
            artifact = _uuid("intro-outro-music", digest)
            fade = show["outroFadeInSeconds"] if kind == "outro" else 0
            self.document.setdefault("rowAudioSpans", []).append(
                {
                    "id": span_id,
                    "startRowId": row_id,
                    "endRowId": item["rowId"],
                    "role": "music",
                    "source": {
                        "mediaReferenceId": artifact,
                        "artifactId": artifact,
                        "artifactVersion": 1,
                        "contentHash": digest,
                    },
                    # The swell, dip and ending are in the file already.
                    "settings": {
                        "gainDb": 0,
                        "fadeInMs": round(fade * 1000),
                        "fadeOutMs": 0,
                    },
                    "timing": timing,
                }
            )
            key = music_event_id(self.document["id"], span_id, artifact)
            self.media_paths[f"event:{key}"] = str(path)
            self.dependencies["introOutro"]["musicSpanIds"].append(span_id)
            if kind == "outro":
                self._outro_span = span_id
        self.rehash()

    def _outro_word(self, item: Json) -> Json:
        """The chosen word, or the one after it if it was deleted (as the app shows)."""
        words: list[tuple[Json, Json]] = []
        for row in self._rows():
            if row["id"] == item["rowId"]:
                break
            if (
                row["type"] == "narration"
                and row["state"] == "active"
                and row.get("plainDirection") is not True
            ):
                words += [
                    (row, token)
                    for token in row["tokens"]
                    if token.get("spoken") is not False
                ]
        start = item["musicStart"]
        by_id = {token["id"]: (row, token) for row, token in words}
        found = next(
            (
                by_id[token_id]
                for token_id in (start["tokenId"], *start["followingTokenIds"])
                if token_id in by_id
            ),
            None,
        )
        if found is None:
            in_row = [pair for pair in words if pair[0]["id"] == start["blockId"]]
            in_next = [pair for pair in words if pair[0]["id"] == start["nextBlockId"]]
            rest = in_row[start["wordsBefore"] :][:1] or in_next[:1] or words[-1:]
            if not rest:
                raise ShowFilesError("The Outro needs a word before it for its music.")
            found = rest[0]
        row, token = found
        return {
            "affinity": "before",
            "blockId": row["id"],
            "tokenId": token["id"],
            "quotedWord": token["value"],
            "anchorVersion": row["version"],
        }

    def without_fade_at_file_start(self, manifest: Mapping[str, Any]) -> bool:
        """Music that plays from its first sample needs no fade in. True if changed."""
        for span in self.document.get("rowAudioSpans", []):
            if span["id"] != self._outro_span or not span["settings"]["fadeInMs"]:
                continue
            event = next(
                entry
                for entry in manifest["events"]
                if entry.get("music", {}).get("spanId") == span["id"]
            )
            if event["sourceRange"]["startFrame"] == 0:
                span["settings"]["fadeInMs"] = 0
                self.rehash()
                return True
        return False


def _publish(path: Path, make: Any) -> None:
    """Make a file beside its destination, then move it there whole."""
    handle, name = tempfile.mkstemp(dir=path.parent, suffix=path.suffix)
    os.close(handle)
    attempt = Path(name)
    try:
        make(attempt)
        attempt.replace(path)
    finally:
        attempt.unlink(missing_ok=True)


def _conform(
    source: Path, path: Path, fps: Fraction, lead: int, frames: int, tools: MediaTools
) -> None:
    # Each new frame shows the animation frame on screen at that moment.
    chain = f"fps={fps.numerator}/{fps.denominator}:round=up"
    if frames:
        # Extend the actual source before sampling it. Otherwise fps conversion
        # may drop the last source frame and tpad would repeat the wrong picture.
        padding_seconds = math.ceil(Fraction(frames, 1) / fps)
        chain = (
            f"tpad=stop_mode=clone:stop_duration={padding_seconds},{chain},"
            f"trim=end_frame={frames},tpad=start_mode=clone:start={lead}"
        )
    result = subprocess.run(
        [
            *(tools.ffmpeg, "-v", "error", "-nostdin", "-y", "-i", str(source)),
            *("-map", "0:v:0", "-an", "-vf", chain, "-c:v", "libx264"),
            *("-preset", "medium", "-crf", "12", "-pix_fmt", "yuv420p"),
            *("-color_range", "tv", "-colorspace", "bt709"),
            *("-color_primaries", "bt709", "-color_trc", "bt709", "-x264-params"),
            "colorprim=bt709:transfer=bt709:colormatrix=bt709",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        raise ShowFilesError(f"Could not prepare the show file {source.name}.")
