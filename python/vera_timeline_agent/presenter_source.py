"""Build one full-size, gradeable Resolve source for a presenter recording.

The recording and its cleaned audio go into a compound clip at the
recording's own size. The edit is cut from that compound, so a grade made
inside it reaches every piece. See the presenter source guide in docs.
"""

from __future__ import annotations

import argparse
import json
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

from .build_jobs import BuildJobError, publish_immutable_output
from .presenter_setup import (
    Composition,
    Framings,
    Json,
    SetupError,
    grade_status,
    load_setup,
    require_day,
    require_id,
    save_setup,
)
from .recorded_word_evidence import canonical_json
from .workflow_package import sha256 as hash_file

EDIT_SIZE = (1920, 1080)
UHD = (3840, 2160)
AUDIO_RATE = 48_000
# Resolve's own names for the frame rates it accepts as a project setting.
RESOLVE_RATES = {
    Fraction(24000, 1001): "23.976",
    Fraction(24): "24",
    Fraction(25): "25",
    Fraction(30000, 1001): "29.97",
    Fraction(30): "30",
    Fraction(50): "50",
    Fraction(60000, 1001): "59.94",
    Fraction(60): "60",
}


class SourceError(ValueError):
    """The source could not be built or did not read back as built."""


@dataclass(frozen=True)
class Recording:
    video: Path
    audio: Path
    width: int
    height: int
    rate: Fraction
    frames: int

    @property
    def stem(self) -> str:
        return self.video.stem


@dataclass(frozen=True)
class Names:
    folder: str
    grade_timeline: str
    source: str
    sample: str

    @classmethod
    def of(cls, stem: str) -> Names:
        return cls(
            folder=f"VERA presenter {stem}",
            grade_timeline=f"{stem} GRADE HERE",
            source=f"{stem} SOURCE",
            sample=f"{stem} FRAMING SAMPLE",
        )


@dataclass(frozen=True)
class Piece:
    """Frames [start, end) of the source, placed at an offset in the edit."""

    start: int
    end: int
    offset: int
    framing: str  # "tight" or "wide"


@dataclass(frozen=True)
class Built:
    project: str
    names: Names
    recording: Recording
    edit_size: tuple[int, int]
    tight_zoom: float
    pieces: tuple[Piece, ...]
    setup: Json | None = None


def _ffprobe(path: Path, stream: str, entries: str) -> dict[str, Any]:
    try:
        raw = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                stream,
                "-show_entries",
                f"stream={entries}",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            check=True,
        ).stdout
        found: dict[str, Any] = json.loads(raw)["streams"][0]
        return found
    except (OSError, subprocess.CalledProcessError, ValueError, LookupError) as error:
        raise SourceError(f"Cannot read {path.name}.") from error


def check_lengths(frames: int, rate: Fraction, audio_samples: int) -> None:
    """The cleaned audio must be the video's length, to within one frame."""
    if abs(Fraction(audio_samples, AUDIO_RATE) - frames / rate) > 1 / rate:
        raise SourceError(
            "The cleaned audio is not the same length as the video. "
            "Make it again from this video."
        )


def probe(video: Path, audio: Path) -> Recording:
    picture = _ffprobe(video, "v:0", "width,height,r_frame_rate,nb_frames")
    sound = _ffprobe(audio, "a:0", "sample_rate,channels,duration_ts")
    try:
        rate = Fraction(picture["r_frame_rate"])
        recording = Recording(
            video=video.resolve(),
            audio=audio.resolve(),
            width=int(picture["width"]),
            height=int(picture["height"]),
            rate=rate,
            frames=int(picture["nb_frames"]),
        )
        sample_rate, channels = int(sound["sample_rate"]), int(sound["channels"])
        samples = int(sound["duration_ts"])
    except (KeyError, ValueError, ZeroDivisionError) as error:
        raise SourceError("Cannot read the recording's size or length.") from error
    if rate not in RESOLVE_RATES or recording.frames <= 0:
        raise SourceError(f"Resolve has no project setting for {float(rate):.3f} fps.")
    if sample_rate != AUDIO_RATE or channels != 1:
        raise SourceError("The audio must be the cleaned 48 kHz mono file.")
    check_lengths(recording.frames, rate, samples)
    return recording


def tight_zoom(source: tuple[int, int], edit: tuple[int, int]) -> float:
    """Zoom that shows a fitted source pixel for pixel; 1.0 if it is no larger."""
    return max(1.0, source[0] / edit[0], source[1] / edit[1])


def _must(ok: Any, what: str) -> None:
    if not ok:
        raise SourceError(f"Resolve refused: {what}.")


def _timelines(project: Any) -> dict[str, Any]:
    found = {}
    for index in range(1, project.GetTimelineCount() + 1):
        timeline = project.GetTimelineByIndex(index)
        found[timeline.GetName()] = timeline
    return found


def _items(timeline: Any, kind: str) -> list[Any]:
    return list(timeline.GetItemListInTrack(kind, 1) or [])


def _append(
    pool: Any, clip: Any, start: int, end: int, record: int, **more: int
) -> Any:
    placed = pool.AppendToTimeline(
        [
            {
                "mediaPoolItem": clip,
                "startFrame": start,
                "endFrame": end,
                "trackIndex": 1,
                "recordFrame": record,
                **more,
            }
        ]
    )
    _must(placed, "placing a clip")
    return placed


def _open_project(resolve: Any, recording: Recording, name: str, existing: bool) -> Any:
    manager = resolve.GetProjectManager()
    listed = list(manager.GetProjectListInCurrentFolder() or [])
    rate = RESOLVE_RATES[recording.rate]
    if not existing:
        if name in listed:
            raise SourceError(f'A project named "{name}" already exists.')
        project = manager.CreateProject(name)
        _must(project, "creating the project")
        _must(project.SetSetting("timelineFrameRate", rate), "the frame rate")
        _must(
            project.SetSetting("timelineResolutionWidth", str(EDIT_SIZE[0]))
            and project.SetSetting("timelineResolutionHeight", str(EDIT_SIZE[1])),
            "the edit size",
        )
        _must(
            project.SetSetting("timelineInputResMismatchBehavior", "scaleToFit"),
            "fitting mismatched sizes to the frame",
        )
        return project
    project = manager.GetCurrentProject()
    if project is None or project.GetName() != name:
        raise SourceError(f'Open the project "{name}" in Resolve first.')
    if Fraction(str(project.GetSetting("timelineFrameRate"))) != Fraction(rate):
        raise SourceError(
            f"The project is not {rate} fps like the recording; "
            "Resolve would have to retime it."
        )
    return project


def _edit_size(project: Any) -> tuple[int, int]:
    if project.GetSetting("timelineInputResMismatchBehavior") != "scaleToFit":
        raise SourceError(
            "Project Settings > Image Scaling > Mismatched resolution files must be "
            '"Scale entire image to fit" for wide framing to show the whole frame.'
        )
    return (
        int(project.GetSetting("timelineResolutionWidth")),
        int(project.GetSetting("timelineResolutionHeight")),
    )


def _make_source(project: Any, recording: Recording, names: Names) -> None:
    pool = project.GetMediaPool()
    folder = pool.AddSubFolder(pool.GetRootFolder(), names.folder)
    _must(folder and pool.SetCurrentFolder(folder), "making the media folder")
    clips = pool.ImportMedia([str(recording.video), str(recording.audio)])
    _must(clips and len(clips) == 2, "importing the recording")
    by_path = {clip.GetClipProperty("File Path"): clip for clip in clips}
    video: Any = by_path.get(str(recording.video))
    audio: Any = by_path.get(str(recording.audio))
    _must(video and audio, "importing the recording")
    size = f"{recording.width}x{recording.height}"
    if video.GetClipProperty("Resolution") != size or video.GetClipProperty(
        "Frames"
    ) != str(recording.frames):
        raise SourceError("Resolve reads the video's size or length differently.")

    timeline = pool.CreateEmptyTimeline(names.grade_timeline)
    _must(
        timeline and project.SetCurrentTimeline(timeline),
        "creating the source timeline",
    )
    _must(
        timeline.SetSetting("useCustomSettings", "1")
        and timeline.SetSetting("timelineResolutionWidth", str(recording.width))
        and timeline.SetSetting("timelineResolutionHeight", str(recording.height)),
        "the source size",
    )
    # A new timeline's A1 is stereo; the cleaned audio is mono.
    _must(
        timeline.AddTrack("audio", "mono") and timeline.DeleteTrack("audio", 1),
        "making a mono audio track",
    )
    start = timeline.GetStartFrame()
    picture = _append(pool, video, 0, recording.frames, start, mediaType=1)
    sound = _append(pool, audio, 0, recording.frames, start, mediaType=2)
    for item in (*picture, *sound):
        if item.GetStart(False) != start or item.GetDuration(False) != recording.frames:
            raise SourceError("Picture and cleaned audio did not land in sync.")
    # Resolve 21.1.1 returns nothing here for picture plus sound even when the
    # compound was made, so the result is read back by check_source instead.
    timeline.CreateCompoundClip(
        [picture[0], sound[0]], {"name": names.source, "startTimecode": "00:00:00:00"}
    )


def check_source(project: Any, recording: Recording, names: Names) -> Any:
    """Read the source back; return its media pool compound clip."""
    timeline = _timelines(project).get(names.grade_timeline)
    if timeline is None:
        raise SourceError(f'Timeline "{names.grade_timeline}" is missing.')
    size = f"{recording.width}x{recording.height}"
    picture, sound = _items(timeline, "video"), _items(timeline, "audio")
    ok = (
        timeline.GetSetting("timelineResolutionWidth") == str(recording.width)
        and timeline.GetSetting("timelineResolutionHeight") == str(recording.height)
        and timeline.GetTrackSubType("audio", 1) == "mono"
        and len(picture) == 1
        and len(sound) == 1
    )
    compound = picture[0].GetMediaPoolItem() if ok else None
    for item in (*picture, *sound) if ok else ():
        clip = item.GetMediaPoolItem()
        ok = ok and (
            clip is not None
            and clip.GetName() == names.source
            and _media_id(clip) == _media_id(compound)
            and clip.GetClipProperty("Type") == "Compound"
            and clip.GetClipProperty("Resolution") == size
            and clip.GetClipProperty("Frames") == str(recording.frames)
            and item.GetStart(False) == timeline.GetStartFrame()
            and item.GetDuration(False) == recording.frames
        )
    if not ok or compound is None:
        raise SourceError(
            f'"{names.source}" does not hold the whole picture and cleaned audio '
            "in sync at the recording's size."
        )
    return compound


def _media_id(clip: Any) -> str:
    return require_id(getattr(clip, "GetMediaId", lambda: None)(), "source media")


def _uid(obj: Any, label: str) -> str:
    return require_id(getattr(obj, "GetUniqueId", lambda: None)(), label)


def matches_piece(item: Any, source_id: str, start: int, piece: Piece) -> bool:
    return bool(
        item.GetStart(False) - start == piece.offset
        and item.GetDuration(False) == piece.end - piece.start
        and item.GetLeftOffset(False) == piece.start
        and _media_id(item.GetMediaPoolItem()) == source_id
    )


def place_piece(
    project: Any, timeline: Any, compound: Any, piece: Piece, framings: Framings
) -> Any:
    """Cut linked picture and sound; return the verified new V1 item."""
    composition = framings.for_piece(piece.framing)
    source_id = _media_id(compound)
    _must(project.SetCurrentTimeline(timeline), "selecting the edit timeline")
    start = timeline.GetStartFrame()
    before = {_uid(item, "timeline item") for item in _items(timeline, "video")}
    _append(
        project.GetMediaPool(), compound, piece.start, piece.end, start + piece.offset
    )
    picture = [
        item
        for item in _items(timeline, "video")
        if _uid(item, "timeline item") not in before
    ]
    if len(picture) != 1 or not matches_piece(picture[0], source_id, start, piece):
        raise SourceError(
            "Could not identify the newly placed presenter picture on V1."
        )
    composition.apply(picture[0])
    return picture[0]


def _read_pieces(timeline: Any, compound: Any, pieces: Sequence[Piece]) -> list[Any]:
    start = timeline.GetStartFrame()
    source_id = _media_id(compound)
    picture = []
    for kind in ("video", "audio"):
        items = sorted(_items(timeline, kind), key=lambda item: item.GetStart(False))
        if len(items) != len(pieces):
            raise SourceError(f"The edit has the wrong number of {kind} pieces.")
        for item, piece in zip(items, pieces, strict=True):
            if not matches_piece(item, source_id, start, piece):
                raise SourceError(
                    f"A {piece.framing} piece did not read back as placed."
                )
            if kind == "video":
                picture.append(item)
    return picture


def check_pieces(
    timeline: Any, compound: Any, pieces: Sequence[Piece], framings: Framings
) -> None:
    for item, piece in zip(
        _read_pieces(timeline, compound, pieces), pieces, strict=True
    ):
        if not framings.for_piece(piece.framing).matches(item):
            raise SourceError(f"A {piece.framing} piece did not read back as placed.")


def sample_pieces(recording: Recording) -> tuple[Piece, ...]:
    """One tight and one wide piece from two different places in the recording."""
    length = max(1, min(round(5 * recording.rate), recording.frames // 4))
    first, second = recording.frames // 4, recording.frames // 2
    return (
        Piece(first, first + length, 0, "tight"),
        Piece(second, second + length, length, "wide"),
    )


def _save_reopen(resolve: Any, name: str, project: Any) -> Any:
    manager = resolve.GetProjectManager()
    expected = _uid(project, "project")
    current = manager.GetCurrentProject()
    if _uid(current, "project") != expected or current.GetName() != name:
        raise SourceError("The current Resolve project changed before save.")
    _must(manager.SaveProject(), "saving the project")
    _must(manager.CloseProject(current), "closing the project")
    reopened = manager.LoadProject(name)
    if _uid(reopened, "project") != expected:
        raise SourceError("A different Resolve project opened after save.")
    return reopened


def _recording_identity(recording: Recording) -> Json:
    try:
        return {
            "video": hash_file(recording.video),
            "audio": hash_file(recording.audio),
        }
    except OSError as error:
        raise SetupError(
            "Cannot identify the recording and its cleaned audio."
        ) from error


def _context(project: Any, recording: Recording) -> Json:
    return {
        "source_size": [recording.width, recording.height],
        "edit_size": list(_edit_size(project)),
        "rate": str(recording.rate),
    }


def _require_edit_context(timeline: Any, context: Json) -> None:
    if list(_edit_size(timeline)) != context["edit_size"]:
        raise SetupError("The timeline's edit size differs from the recording setup.")


def recording_setup(
    project: Any, recording: Recording, setup_file: Path, compound: Any
) -> Json:
    data = load_setup(setup_file, _uid(project, "project"))
    return _bound_profile(project, recording, data, compound)


def _bound_profile(
    project: Any, recording: Recording, data: Json, compound: Any
) -> Json:
    profile = data["recordings"].get(recording.stem)
    if not isinstance(profile, dict):
        raise SetupError(f"No saved setup for {recording.stem}.")
    if profile.get("files") != _recording_identity(recording):
        raise SetupError("The saved setup belongs to different recording files.")
    validate_profile(project, recording, compound, profile)
    return profile


def validate_profile(
    project: Any, recording: Recording, compound: Any, profile: Json
) -> Framings:
    if profile.get("project") != _uid(project, "project") or profile.get(
        "source"
    ) != _media_id(compound):
        raise SetupError(
            "The saved setup belongs to a different Resolve project or source."
        )
    if profile.get("context") != _context(project, recording):
        raise SetupError("The recording and edit geometry differ from the saved setup.")
    require_day(profile.get("day"))
    grade_status(profile)
    return Framings.parse(profile.get("framings"))


def _initial_setup(
    data: Json,
    recording: Recording,
    project: Any,
    day: str,
    new_day: bool,
    fresh_setup: bool,
    zoom: float,
    files: Json,
) -> Json:
    if recording.stem in data["recordings"]:
        raise SetupError(f"Setup already exists for {recording.stem}.")
    context = _context(project, recording)
    default = data["days"].get(day)
    grade_reference = None
    if new_day or fresh_setup:
        known_day = day in data["days"] or any(
            isinstance(profile, dict) and profile.get("day") == day
            for profile in data["recordings"].values()
        )
        if new_day and known_day:
            raise SetupError(
                f"Shoot day {day} already has a recording. "
                "Capture its day default or use --fresh-setup."
            )
        if fresh_setup and not known_day:
            raise SetupError(f"Unknown shoot day {day}. Use --new-shoot-day first.")
        framings = Framings.neutral(zoom)
    else:
        if not isinstance(default, dict):
            raise SetupError(
                f"No captured default for shoot day {day}. "
                "Use --new-shoot-day for its first recording."
            )
        if default.get("context") != context:
            raise SetupError(
                "The shoot-day default has different recording or edit geometry. "
                "Use --fresh-setup for this recording."
            )
        framings = Framings.parse(default.get("framings"))
        if grade_status(default) == "confirmed":
            grade_reference = default.get("grade_still")
            if not isinstance(grade_reference, str) or not grade_reference.strip():
                raise SetupError(
                    "The shoot-day default is missing its Gallery still name."
                )
    return {
        "day": day,
        "files": files,
        "project": data["project"],
        "context": context,
        "framings": framings.properties(),
        "framing_default": not (new_day or fresh_setup),
        "grade": "pending",
        "grade_reference": grade_reference,
    }


def capture_setup(
    resolve: Any,
    recording: Recording,
    *,
    project_name: str,
    setup_file: Path,
    grade: str | None = None,
    set_day_default: bool = False,
    day_grade_still: str | None = None,
) -> Json:
    """Read a saved sample and publish both framings together, locally."""
    project = _open_project(resolve, recording, project_name, existing=True)
    data = load_setup(setup_file, _uid(project, "project"))
    names = Names.of(recording.stem)
    compound = check_source(project, recording, names)
    profile = _bound_profile(project, recording, data, compound)
    timeline = _timelines(project).get(names.sample)
    if _uid(timeline, "sample timeline") != profile.get("sample"):
        raise SetupError("The saved setup belongs to a different sample timeline.")
    _require_edit_context(timeline, profile["context"])
    pieces = sample_pieces(recording)
    items = _read_pieces(timeline, compound, pieces)
    captured = {
        piece.framing: Composition.capture(item).properties()
        for piece, item in zip(pieces, items, strict=True)
    }
    if captured != profile["framings"]:
        profile["framing_default"] = False
    profile["framings"] = captured
    if grade is not None:
        profile["grade"] = grade
    grade_status(profile)
    day_grade_still = day_grade_still.strip() if day_grade_still else None
    if day_grade_still and (not set_day_default or grade != "confirmed"):
        raise SetupError(
            "A day grade still requires a confirmed grade and --set-day-default."
        )
    if set_day_default:
        if grade == "confirmed" and not day_grade_still:
            raise SetupError(
                "Name the saved Resolve Gallery still with --day-grade-still."
            )
        previous = data["days"].get(profile["day"])
        default = {
            "grade": "pending",
            "grade_still": None,
            **(previous if isinstance(previous, dict) else {}),
            "context": profile["context"],
            "framings": captured,
        }
        if grade == "confirmed":
            default.update(grade=grade, grade_still=day_grade_still)
        data["days"][profile["day"]] = default
    save_setup(setup_file, data)
    return profile


def build_source(
    resolve: Any,
    recording: Recording,
    *,
    project_name: str,
    existing_project: bool = False,
    sample: bool = False,
    setup_file: Path | None = None,
    shoot_day: str | None = None,
    new_shoot_day: bool = False,
    fresh_setup: bool = False,
) -> Built:
    day = require_day(shoot_day) if setup_file is not None else None
    if new_shoot_day and fresh_setup:
        raise SetupError("Use either --new-shoot-day or --fresh-setup.")
    if setup_file is None and (shoot_day is not None or new_shoot_day or fresh_setup):
        raise SetupError("Use a local setup file to identify a shoot day.")
    if setup_file is not None:
        if not existing_project and (setup_file.exists() or not new_shoot_day):
            raise SetupError(
                "A new Resolve project requires a new setup file and --new-shoot-day."
            )
        if not setup_file.parent.is_dir():
            raise SetupError("The setup file's parent folder is missing.")
    files = _recording_identity(recording) if setup_file is not None else None
    names = Names.of(recording.stem)
    project = _open_project(resolve, recording, project_name, existing_project)
    edit = _edit_size(project)
    zoom = tight_zoom((recording.width, recording.height), edit)
    data, profile, pending = None, None, None
    if setup_file is not None:
        project_id = _uid(project, "project")
        pending = setup_file.with_name(f".{setup_file.name}.{recording.stem}.pending")
        data = load_setup(setup_file, project_id, create=new_shoot_day)
        if pending.exists():
            receipt = load_setup(pending, project_id)
            compound = check_source(project, recording, names)
            profile = _bound_profile(project, recording, receipt, compound)
            inherit = not (new_shoot_day or fresh_setup)
            if profile["day"] != day or profile.get("framing_default") is not inherit:
                raise SetupError(
                    "Use the original shoot day and setup options to retry."
                )
            pieces = sample_pieces(recording)
            _check_sample(
                project,
                names,
                compound,
                pieces,
                Framings.parse(profile["framings"]),
                profile,
            )
            _publish_setup(setup_file, pending, data, recording.stem, profile)
            return Built(project_name, names, recording, edit, zoom, pieces, profile)
    taken = _timelines(project)
    folders = project.GetMediaPool().GetRootFolder().GetSubFolderList()
    if (
        names.grade_timeline in taken
        or names.sample in taken
        or any(folder.GetName() == names.folder for folder in folders)
    ):
        raise SourceError(f'This project already has a source for "{recording.stem}".')
    framings = Framings.neutral(zoom)
    if data is not None and day is not None and files is not None:
        profile = _initial_setup(
            data, recording, project, day, new_shoot_day, fresh_setup, zoom, files
        )
        framings = Framings.parse(profile["framings"])
        sample = True
    try:
        pieces = _build(
            resolve, project, recording, names, project_name, sample, framings, profile
        )
    except (SourceError, SetupError) as error:
        left = (
            f'Media folder "{names.folder}" and its timelines may be left unsaved '
            f'in "{project_name}"; remove them before trying again.'
            if existing_project
            else f'The unfinished project "{project_name}" is left in Resolve; '
            "delete it or choose another --project name."
        )
        raise SourceError(f"{error} {left}") from error
    if (
        setup_file is not None
        and pending is not None
        and data is not None
        and profile is not None
    ):
        receipt = {**data, "days": {}, "recordings": {recording.stem: profile}}
        try:
            publish_immutable_output(pending, canonical_json(receipt))
        except (OSError, BuildJobError) as error:
            raise SetupError(
                "The recording was saved, but its setup receipt could not be written: "
                f"{pending}."
            ) from error
        _publish_setup(setup_file, pending, data, recording.stem, profile)
    return Built(project_name, names, recording, edit, zoom, pieces, profile)


def _publish_setup(
    path: Path, pending: Path, data: Json, stem: str, profile: Json
) -> None:
    saved = data["recordings"].get(stem)
    if saved is not None and saved != profile:
        raise SetupError(
            f"Setup already exists for {stem} and differs from the receipt."
        )
    try:
        if saved is None:
            data["recordings"][stem] = profile
            save_setup(path, data)
        pending.unlink(missing_ok=True)
    except (SetupError, OSError) as error:
        raise SetupError(
            f"{error} The recording is saved. Retry ingest with --existing-project "
            "and the same setup options to finish publication."
        ) from error


def _check_sample(
    project: Any,
    names: Names,
    compound: Any,
    pieces: Sequence[Piece],
    framings: Framings,
    profile: Json | None,
) -> None:
    reopened = _timelines(project).get(names.sample)
    if reopened is None:
        raise SourceError(f'Timeline "{names.sample}" is missing after reopen.')
    if profile is not None:
        if _uid(reopened, "sample timeline") != profile.get("sample"):
            raise SetupError("The framing sample changed identity after reopen.")
        _require_edit_context(reopened, profile["context"])
    check_pieces(reopened, compound, pieces, framings)


def _build(
    resolve: Any,
    project: Any,
    recording: Recording,
    names: Names,
    project_name: str,
    sample: bool,
    framings: Framings,
    profile: Json | None,
) -> tuple[Piece, ...]:
    _make_source(project, recording, names)
    compound = check_source(project, recording, names)
    pieces = sample_pieces(recording) if sample else ()
    if sample:
        timeline = project.GetMediaPool().CreateEmptyTimeline(names.sample)
        _must(timeline, "creating the framing sample timeline")
        if profile is not None:
            _require_edit_context(timeline, profile["context"])
            profile["sample"] = _uid(timeline, "sample timeline")
            profile["source"] = _media_id(compound)
        for piece in pieces:
            place_piece(project, timeline, compound, piece, framings)

    project = _save_reopen(resolve, project_name, project)
    compound = check_source(project, recording, names)
    if profile is not None:
        validate_profile(project, recording, compound, profile)
    if sample:
        _check_sample(project, names, compound, pieces, framings, profile)
    project.SetCurrentTimeline(_timelines(project)[names.grade_timeline])
    return pieces


def report(built: Built) -> str:
    recording, names = built.recording, built.names
    size = f"{recording.width}x{recording.height}"
    lines = [
        f'Built "{names.source}" ({size}, {recording.frames} frames) in project '
        f'"{built.project}".',
        "Checked after save, close and reopen: the picture and the cleaned audio "
        "start together and are the same length.",
    ]
    short_side, long_side = sorted((recording.width, recording.height))
    if long_side < UHD[0] or short_side < UHD[1]:
        lines.append(
            f"This recording is {size}, not 4K, so the source is built at {size}."
        )
    if built.setup is not None:
        lines.extend(setup_report(built.setup))
    elif built.tight_zoom == 1.0:
        lines.append(
            "It is no larger than the edit, so tight and wide are the same picture."
        )
    else:
        lines.append(
            f"Tight framing is zoom {built.tight_zoom:g} (pixel for pixel); "
            "wide is zoom 1 (the whole frame)."
        )
    lines.append(
        f'To grade: open timeline "{names.grade_timeline}", right-click the clip, '
        "choose Open in Timeline, and grade the video there. Every piece cut from "
        f'"{names.source}" follows.'
    )
    if built.pieces:
        lines.append(
            f'Timeline "{names.sample}" holds a tight and a wide piece to try it on.'
        )
    return "\n".join(lines)


def setup_report(profile: Json) -> list[str]:
    framing = (
        "copied from the shoot-day default"
        if profile["framing_default"]
        else "stored for this recording"
    )
    lines = [f"Shoot day {profile['day']}. Wide and tight framing {framing}."]
    if grade_status(profile) == "confirmed":
        lines.append("Grade confirmed by the operator.")
    elif reference := profile.get("grade_reference"):
        lines.append(
            f'Grade pending. Apply the Gallery still "{reference}" in Resolve.'
        )
    else:
        lines.append("Grade pending. Set it in Resolve.")
    return lines


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("--audio", type=Path, required=True, help="cleaned WAV (#92)")
    parser.add_argument("--project", help="name for the new Resolve project")
    parser.add_argument(
        "--existing-project", help="add to this project, already open in Resolve"
    )
    parser.add_argument(
        "--resolve-app",
        type=Path,
        metavar="BUNDLE.app",
        help="Resolve Studio app bundle",
    )
    parser.add_argument(
        "--sample",
        action="store_true",
        help="also cut one tight and one wide piece into a sample timeline",
    )
    parser.add_argument(
        "--setup", type=Path, help="project's local recording setup file"
    )
    parser.add_argument("--shoot-day", help="explicit shoot date (YYYY-MM-DD)")
    setup_mode = parser.add_mutually_exclusive_group()
    setup_mode.add_argument(
        "--new-shoot-day",
        action="store_true",
        help="start that day from neutral framing",
    )
    setup_mode.add_argument(
        "--fresh-setup",
        action="store_true",
        help="start this recording from neutral framing on an existing shoot day",
    )
    parser.add_argument(
        "--capture",
        action="store_true",
        help="read the recording's saved framing sample",
    )
    parser.add_argument(
        "--grade-status",
        choices=("pending", "confirmed"),
        help="record the operator's grade status during capture",
    )
    parser.add_argument(
        "--set-day-default",
        action="store_true",
        help="use this capture for future ingests of the same shoot day",
    )
    parser.add_argument(
        "--day-grade-still",
        help="saved Resolve Gallery still used as the day grade reference",
    )
    args = parser.parse_args(argv)
    if args.project and args.existing_project:
        parser.error("use --project or --existing-project, not both")
    if args.capture:
        if args.setup is None or not args.existing_project:
            parser.error("--capture requires --setup and --existing-project")
        if args.shoot_day or args.new_shoot_day or args.fresh_setup or args.sample:
            parser.error("--capture uses the recording's saved day and sample")
    elif args.grade_status or args.set_day_default or args.day_grade_still:
        parser.error("grade status and day default options require --capture")
    # Imported here so probing and tests need no Resolve installation.
    from .build_jobs import NeedsAction, UncertainResult
    from .build_timeline_once import _external_resolve, exclusive_resolve_build

    try:
        recording = probe(args.video, args.audio)
        name = (
            args.existing_project
            or args.project
            or f"{recording.stem} presenter source"
        )
        with exclusive_resolve_build():
            resolve = _external_resolve(args.resolve_app)
            if args.capture:
                captured = capture_setup(
                    resolve,
                    recording,
                    project_name=name,
                    setup_file=args.setup,
                    grade=args.grade_status,
                    set_day_default=args.set_day_default,
                    day_grade_still=args.day_grade_still,
                )
                print("\n".join(setup_report(captured)))
                return 0
            built = build_source(
                resolve,
                recording,
                project_name=name,
                existing_project=args.existing_project is not None,
                sample=args.sample,
                setup_file=args.setup,
                shoot_day=args.shoot_day,
                new_shoot_day=args.new_shoot_day,
                fresh_setup=args.fresh_setup,
            )
    except (
        SourceError,
        SetupError,
        BuildJobError,
        NeedsAction,
        UncertainResult,
    ) as error:
        parser.exit(1, f"Presenter source: {error}\n")
    print(report(built))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
